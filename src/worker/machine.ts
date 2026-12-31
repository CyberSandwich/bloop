// The pure session state machine of one screen (seam: pairing). No I/O, no clock, no
// randomness: the Screen object draws values, reads the clock and applies the effects, in order.
// The types, the dispatcher and the deadlines live here; each event's reducer lives in machine/.

import type {
  DerivedFlags,
  EndReason,
  ErrorCode,
  FileType,
  Held,
  ItemKind,
  JoinShown,
  Kind,
  LinkOpen,
  LinkPurpose,
  ListFolder,
  Mode,
  OpenMode,
  PairingAccountError,
  PhoneItemExtra,
  SessionState,
  Shown,
} from "../shared/protocol.ts";
import type { ItemDraft, ItemRef, SentLink } from "./items.ts";
import { add } from "./machine/add.ts";
import { control, end, fetched, join, launched, length, moduleMoved, seen, started } from "./machine/control.ts";
import { closedApart, kept, lookAt, openedApart } from "./machine/idle.ts";
import { linkOpen, linkOpened } from "./machine/link.ts";
import { approve, derivedHeld, derivedQueued, derivedReady, fallback, listed } from "./machine/lists.ts";
import {
  cancel,
  claim,
  codeKept,
  codeLost,
  codeNext,
  heard,
  match,
  restart,
  socket,
  timer,
} from "./machine/pairing.ts";
import { remove } from "./machine/remove.ts";
import { renamed } from "./machine/rename.ts";
import { stageAdd, stageReady, stageRemove } from "./machine/stage.ts";
import { closeAtFor, fail, inSession, ok, SECOND } from "./machine/step.ts";

export interface Code {
  value: string;
  issuedAt: number;
  /** Hard expiry: issuedAt + (ttl + grace). A code is never claimable at or after it. */
  expiresAt: number;
  /** The Directory has not said it took the code: no view shows it. Absent once it has. */
  pending?: true;
  /** When it took the place of the code before, whose grace runs from here; absent on codes stored without it. */
  keptAt?: number;
}
export interface FileRef {
  source: "mock" | "graph" | "guest" | "library";
  ref: string;
  name: string;
  type: FileType;
  /** Bytes, when the source said; the demo screen shows it on the file card. */
  size?: number;
  /** The viewer it opens in; absent on items stored before kinds, which read `kindOf(type)` (`showOf`). */
  show?: ItemKind;
  /** What conversion produced, set by `derivedReady`; absent or null until then. */
  derived?: DerivedFlags | null;
  /** Set by `derivedHeld`: its conversion ended with no result. */
  held?: Held;
}

/**
 * A file Add a File is storing or has stored: `id` is its `guest_item` row, `ref` its R2 key, which becomes the item's
 * ref at approval and is never sent to a phone or a screen. Until `ready` the type is the name's and the size the
 * declared one; `stage.ready` replaces them with the server's own findings once the bytes are whole and checked.
 */
export interface StagedRow {
  id: string;
  ref: string;
  name: string;
  type: FileType;
  size: number;
  ready: boolean;
  /** As on the item (`FileRef`), which takes them over at approval; `extra` is the phone's alone. */
  derived?: DerivedFlags | null;
  held?: Held;
  extra?: PhoneItemExtra;
}

/** Why an approved session never started (REL-16): the last cause seen before its start deadline or its earlier end. */
export type StartCause = "launch_no_fetch" | "fetch_refused" | "fo_fallback" | "timeout" | "ended_early";

/** Who sent a `control`: the phone's remote (pid) or the screen's own tap (sid). */
type Sender = "phone" | "screen";

export interface Machine {
  state: SessionState;
  mode: Mode;
  codes: { current: Code | null; previous: Code | null };
  /** Issue times in the last minute. */
  codeRequests: number[];
  /** Set by a claim. Kept through `ended` (secretHash, kind, match, sessionId, downloaded, launched only) so the phone can still read "ended". */
  pairing: {
    sessionId: string;
    kind: Kind;
    match: string;
    claimedAt: number;
    /** The last request of the phone that holds the claim, while it waits for approval. Absent: only the claim. */
    heardAt?: number;
    secretHash: string;
    listed: string[];
    userId: string | null;
    passHash: string | null;
    /** True from the claim on. False only on one stored before that, until its phone picks the match from `choices`; absent: true. */
    confirmed?: boolean;
    /** Such a claim's three choices in display order. */
    choices?: string[] | null;
    /** The claiming sign-in's `phone_session.public_id`, pinned with `userId`; null with no user. */
    phoneSession?: string | null;
    /** Files this phone added that are whole and checked, awaiting approval; never in a screen's view (DROP-17). */
    staged: StagedRow[];
    /** A download link was asked for by this pairing's screen; absent until the first, so stored data stays valid. */
    downloaded?: boolean;
    /** The screen handed a file to PowerPoint; absent until then, as above. */
    launched?: boolean;
  } | null;
  /** The approved items, in `orderItems` order. Exists from approval. */
  session: {
    items: ItemRef[];
    approvedAt: number | null;
    endsAt: number | null;
    /** The phone's last press; absent: none since approval. What keeps a session open without the phone counts from here. */
    pressedAt?: number;
    /** The end for which it was asked whether a film or a clock runs (machine/idle.ts `lookAt`). */
    lookedEnd?: number;
    /**
     * The item last opened outside the page: a PDF in a window, or with `app` a deck in PowerPoint. `usual`: the end the
     * session has without it (machine/idle.ts). Absent: none was, or its window was closed.
     */
    apart?: { item: string; app?: true; usual: number };
    /** The end last written to the audit, or the approved end once a change went unaudited; absent: never changed. */
    auditedEndsAt?: number;
    openMode: OpenMode | null;
    firstOpenAt: number | null;
    /** Links minted so far per item index, the first included (PC-02: each item gets 1 + LINK_MINTS_PER_ITEM). */
    minted: number[];
    /**
     * Items the phone took out, for its Undo (machine/remove.ts), each with its count of links. `order`: the ids of all that
     * is here or out, as they stood; `given`: how many ids were ever given; `moves`: how many times something went out,
     * came back or was added, counted as far as they are audited. Absent: none was taken out or added.
     */
    taken?: { order: string[]; given: number; moves?: number; out: { item: ItemRef; minted: number }[] };
    /** What the screen shows, set by `control`; null until then. */
    shown: Shown | null;
    /** The last `control` seq applied from each sender (PAIR-13); 0 until then. */
    seq: Record<Sender, number>;
    /** The phone's last ask to open a link on the screen (LINK-02); absent until the first, so stored data stays valid. */
    linkOpen?: LinkOpen | null;
    /** The join code on the screen, null once it is down; absent until the first, so stored data stays valid. */
    join?: JoinShown | null;
    /** The machine's `v` after the phone last changed `shown`: a screen report on an older view would rewind it. */
    phoneV?: number;
    /** The newest view the screen says it drew; below `phoneV`, the phone's turn is not on the screen yet. */
    screenV?: number;
    /** Phone-only data per item id, kept apart from the items so the screen's view cannot carry it. */
    extra?: Record<string, PhoneItemExtra>;
    /** The library's folders the items came from, as they were named then; phone-only too. Absent: all lay at the top. */
    folders?: ListFolder[];
    /** When the first `shown` applied; never moved after. */
    firstShownAt?: number | null;
    /** When the screen first showed or fetched anything; null until then. */
    startedAt?: number | null;
    /** Approval plus START_SECONDS while nothing has started; null once started or once the failure is recorded. */
    startBy?: number | null;
    /** The last hint of why nothing started, read at `startBy`. */
    startCause?: StartCause | null;
  } | null;
  endedAt: number | null;
  endReason: EndReason | null;
  /** Only in waiting and ended, and only while no socket is open. */
  closeAt: number | null;
  /** Open WebSocket count, set by the `socket` event. */
  sockets: number;
  /** Counts every applied change and rides in every view, so a client keeps the newer of two views of one state. */
  v: number;
}

export type Event =
  | { e: "code.next"; now: number; value: string } // value drawn by the caller
  | { e: "code.kept"; now: number; value: string } // the Directory took this code: the screen may show it
  | { e: "code.lost"; now: number; value: string } // the Directory did not take it: no phone could claim by it
  | {
      e: "claim";
      now: number;
      code: string;
      sessionId: string;
      secretHash: string;
      match: string;
      kind: Kind;
      userId: string | null;
      /** The claiming sign-in's public id, kept only with a user. */
      phoneSession?: string | null;
      passHash: string | null;
    }
  | { e: "heard"; now: number } // the phone that holds the claim asked for something
  | { e: "match"; now: number; choice: string } // the phone's pick of the number on the screen
  | { e: "listed"; now: number; ids: string[] }
  // extra: the phone-only data of files already converted, by ref
  // staged: ids of the phone's own staged files, approved with the listed ones
  // links: addresses a guest's or a demo's phone sent, judged by the route
  // folders: those the items' `folderId` speak of
  | {
      e: "approve";
      now: number;
      items: ItemDraft[];
      extra?: Record<string, PhoneItemExtra>;
      staged?: string[];
      links?: SentLink[];
      folders?: ListFolder[];
    }
  // more in the session that runs, each part as above
  | {
      e: "add";
      now: number;
      items: ItemDraft[];
      extra?: Record<string, PhoneItemExtra>;
      staged?: string[];
      links?: SentLink[];
      folders?: ListFolder[];
    }
  | { e: "remove"; now: number; items: string[]; undo: boolean } // the phone takes items out of the session, or puts them back, all or none
  | { e: "stage.add"; now: number; row: StagedRow }
  | { e: "stage.ready"; now: number; id: string; type: FileType; size: number }
  | { e: "stage.remove"; now: number; id: string }
  | { e: "derivedReady"; now: number; ref: string; derived: DerivedFlags; extra: PhoneItemExtra }
  | { e: "derivedHeld"; now: number; ref: string; held: Held }
  | { e: "derivedQueued"; now: number; ref: string }
  | { e: "renamed"; now: number; id: string; name: string } // what the library calls the owner's file, module or link `id` now
  | { e: "started"; now: number; cause: "fetch_refused" | "fo_fallback" } // a hint the Screen object saw
  | { e: "launched"; now: number; mode: OpenMode }
  | { e: "fetched"; now: number }
  | { e: "apart"; now: number; item: string; app: boolean } // a PDF opened in its own window, or a deck in PowerPoint
  | { e: "closed"; now: number } // the screen saw the PDF's window closed
  | { e: "control"; now: number; from: "phone"; seq: number; shown: Shown } // the phone's remote
  | { e: "control"; now: number; from: "screen"; seq: number; shown: Shown; base: number } // the screen's own tap; base: the v of its last view
  | { e: "seen"; now: number; base: number } // the screen drew the view with this v
  | { e: "module"; now: number; item: string; seq: number; changed: boolean; by: "phone" | "room" } // an act in a module, the phone's or its audience's; changed: its game, kept by do/modules.ts, moved
  | { e: "join"; now: number; shown: JoinShown | null } // the join code the screen draws from now on; null: none
  | { e: "link.open"; now: number; item: string } // the phone asks the screen to open a link item
  | { e: "link.opened"; now: number; n: number; opened: boolean; refused?: true } // the screen's answer to ask `n`
  | { e: "length"; now: number; seconds: number } // the phone sets the end
  | { e: "pressed"; now: number } // the phone did something in the session that changes nothing else here
  | { e: "fallback"; now: number; mode: LinkPurpose; item: number | null; maxMints: number } // null: the launched item; maxMints: per item, after its first link
  | { e: "cancel"; now: number }
  | { e: "restart"; now: number }
  | { e: "end"; now: number; by: "phone" | "screen" | "system" | "account" } // account: endFromOwner
  | { e: "socket"; now: number; open: number } // open socket count
  | { e: "timer"; now: number; running?: boolean }; // running: a film or a clock runs on the stage

export type AuditType =
  | "claimed"
  | "approved"
  | "item.added"
  | "item.removed"
  | "link.minted"
  | "link.fetched"
  | "link.refused"
  | "canceled"
  | "ended"
  | "guest.deleted"
  | "session.length";
export type MetricName =
  | "scan_to_open_ms"
  | "approve_to_open_ms"
  | "failure"
  | "fallback"
  | "session_minutes"
  | "start_ok"
  | "start_failed";

export type Effect =
  | { fx: "directory.put"; code: string; expiresAt: number }
  | { fx: "directory.remove"; code: string }
  | { fx: "push"; to: "screen" | "phone" | "both" }
  | { fx: "mint"; purpose: LinkPurpose; item: number }
  | { fx: "revokeLinks" }
  // Residue.server: the session's guest files, or only those of `items` (guest_item ids) when it is given
  | { fx: "purge"; file: FileRef | null; items?: string[] }
  | { fx: "audit"; type: AuditType; actor: "screen" | "phone" | "system"; cause?: MachineError }
  | { fx: "metric"; name: MetricName; ms?: number; cause?: ErrorCode }
  | { fx: "start"; ok: boolean; cause: StartCause | null } // one data point per session (REL-16): no name, email or IP
  | { fx: "deleteAll" };

/** The live pick's codes are phone-only, so they are AppErrors (errors-app.js), not ErrorCodes. */
export type MachineError = ErrorCode | PairingAccountError;
export type Step = { ok: true; next: Machine; effects: Effect[] } | { ok: false; error: MachineError };

export interface MachineConfig {
  codeTtlSeconds: number;
  codeGraceSeconds: number;
  claimTimeoutSeconds: number;
  closeAfterSeconds: number;
  maxCodesPerMinute: number;
  endedMinSeconds: number;
  /** A session ends this long after the last act in it. */
  idleSeconds: number;
  /** The same while the item shown is open in a window or an app of its own. */
  apartSeconds: number;
  /** The longest a live session stays open by what is not the phone's: from its last press. */
  aloneSeconds: number;
  /** The longest a demo lasts, from its approval. */
  demoMaxSeconds: number;
}

/** The event of one name. */
export type EventOf<K extends Event["e"]> = Extract<Event, { e: K }>;

export function createMachine(mode: Mode, now: number, cfg: MachineConfig): Machine {
  return {
    state: "waiting",
    mode,
    codes: { current: null, previous: null },
    codeRequests: [],
    pairing: null,
    session: null,
    endedAt: null,
    endReason: null,
    closeAt: closeAtFor(0, now, cfg),
    sockets: 0,
    v: 0,
  };
}

/** One event applied: a changed machine counts it in `v`; a no-op returns the machine itself. */
export function transition(m: Machine, ev: Event, cfg: MachineConfig): Step {
  const step = kept(m, apply(m, ev, cfg), ev, cfg);
  return step.ok && step.next !== m ? { ...step, next: { ...step.next, v: m.v + 1 } } : step;
}

function apply(m: Machine, ev: Event, cfg: MachineConfig): Step {
  if (m.state === "closed") return fail("screen_gone");
  switch (ev.e) {
    case "code.next":
      return codeNext(m, ev, cfg);
    case "code.kept":
      return codeKept(m, ev);
    case "code.lost":
      return codeLost(m, ev);
    case "claim":
      return claim(m, ev, cfg);
    case "heard":
      return heard(m, ev, cfg, nextDeadline(m, cfg));
    case "match":
      return match(m, ev, cfg);
    case "cancel":
      return cancel(m, ev, cfg);
    case "restart":
      return restart(m, ev, cfg);
    case "socket":
      return socket(m, ev, cfg);
    case "timer":
      return timer(m, ev, cfg, nextDeadline(m, cfg));
    case "listed":
      return listed(m, ev);
    case "approve":
      return approve(m, ev, cfg);
    case "add":
      return add(m, ev);
    case "remove":
      return remove(m, ev);
    case "stage.add":
      return stageAdd(m, ev);
    case "stage.ready":
      return stageReady(m, ev);
    case "stage.remove":
      return stageRemove(m, ev);
    case "fallback":
      return fallback(m, ev);
    case "derivedReady":
      return derivedReady(m, ev);
    case "derivedHeld":
      return derivedHeld(m, ev);
    case "derivedQueued":
      return derivedQueued(m, ev);
    case "renamed":
      return renamed(m, ev);
    case "control":
      return control(m, ev);
    case "seen":
      return seen(m, ev);
    case "module":
      return moduleMoved(m, ev);
    case "join":
      return join(m, ev);
    case "link.open":
      return linkOpen(m, ev);
    case "link.opened":
      return linkOpened(m, ev);
    case "pressed":
      return inSession(m) ? ok(m) : fail("wrong_state");
    case "length":
      return length(m, ev, cfg);
    case "launched":
      return launched(m, ev);
    case "fetched":
      return fetched(m, ev);
    case "apart":
      return openedApart(m, ev);
    case "closed":
      return closedApart(m);
    case "started":
      return started(m, ev);
    case "end":
      return end(m, ev, cfg);
  }
}

/** A claim the phone keeps renewing ends this many claim timeouts after the scan, whatever it asks. */
export const CLAIM_MAX_WAITS = 3;

/** Earliest deadline for the single alarm, or null for none. */
export function nextDeadline(m: Machine, cfg: MachineConfig): number | null {
  switch (m.state) {
    case "waiting":
    case "ended":
      return m.closeAt;
    case "claimed":
    case "choosing": {
      const p = m.pairing;
      if (!p) return null;
      const wait = cfg.claimTimeoutSeconds * SECOND;
      return Math.min((p.heardAt ?? p.claimedAt) + wait, p.claimedAt + CLAIM_MAX_WAITS * wait);
    }
    case "approved":
    case "opening":
    case "open": {
      if (!m.session) return null;
      const { startBy, endsAt } = m.session;
      const due = [startBy, lookAt(m.session, cfg), endsAt].filter((t) => typeof t === "number");
      return due.length ? Math.min(...due) : null;
    }
    case "closed":
      return null;
  }
}
