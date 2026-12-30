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
  Kind,
  LinkOpen,
  LinkPurpose,
  Mode,
  OpenMode,
  PairingAccountError,
  PhoneItemExtra,
  SessionState,
  Shown,
} from "../shared/protocol.ts";
import type { ItemDraft, ItemRef } from "./items.ts";
import { control, end, fetched, launched, length, seen, started } from "./machine/control.ts";
import { linkOpen, linkOpened } from "./machine/link.ts";
import { approve, derivedHeld, derivedQueued, derivedReady, fallback, listed, openClick } from "./machine/lists.ts";
import { cancel, claim, codeKept, codeLost, codeNext, match, restart, socket, timer } from "./machine/pairing.ts";
import { stageAdd, stageReady, stageRemove } from "./machine/stage.ts";
import { closeAtFor, fail, SECOND } from "./machine/step.ts";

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
    secretHash: string;
    listed: string[];
    userId: string | null;
    passHash: string | null;
    /** False until the phone picks the match from `choices`. Absent on a pairing stored before the pick: confirmed. */
    confirmed?: boolean;
    /** The three choices in display order. */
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
  /** The approved items, in `orderItems` order. Exists from `offered` (guest) or from approval; approvedAt and endsAt are null while offered. */
  session: {
    items: ItemRef[];
    approvedAt: number | null;
    endsAt: number | null;
    /** The end last written to the audit, or the approved end once a change went unaudited; absent: never changed. */
    auditedEndsAt?: number;
    openMode: OpenMode | null;
    firstOpenAt: number | null;
    /** Links minted so far per item index, the first included (PC-02: each item gets 1 + LINK_MINTS_PER_ITEM). */
    minted: number[];
    /** What the screen shows, set by `control`; null until then. */
    shown: Shown | null;
    /** The last `control` seq applied from each sender (PAIR-13); 0 until then. */
    seq: Record<Sender, number>;
    /** The phone's last ask to open a link on the screen (LINK-02); absent until the first, so stored data stays valid. */
    linkOpen?: LinkOpen | null;
    /** The machine's `v` after the phone last changed `shown`: a screen report on an older view would rewind it. */
    phoneV?: number;
    /** The newest view the screen says it drew; below `phoneV`, the phone's turn is not on the screen yet. */
    screenV?: number;
    /** Phone-only data per item id, kept apart from the items so the screen's view cannot carry it. */
    extra?: Record<string, PhoneItemExtra>;
    /** When the first `shown` applied; never moved after. */
    firstShownAt?: number | null;
    /** When the screen first showed or fetched anything; null until then. */
    startedAt?: number | null;
    /** Approval plus START_SECONDS while nothing has started; null once started or once the failure is recorded. */
    startBy?: number | null;
    /** The last hint of why nothing started, read at `startBy`. */
    startCause?: StartCause | null;
  } | null;
  /** A guest upload's progress, while uploading. */
  upload?: { bytes: number; total: number } | null;
  uploadAt: number | null;
  offerAt: number | null;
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
      /** The three drawn choices, the match among them; a claim without them is `bad_request`. */
      choices?: string[] | null;
    }
  | { e: "match"; now: number; choice: string } // the phone's pick of the number on the screen
  | { e: "listed"; now: number; ids: string[] }
  // minutes: the starting length; extra: the phone-only data of files already converted, by ref
  // staged: ids of the phone's own staged files, approved with the listed ones
  | {
      e: "approve";
      now: number;
      items: ItemDraft[];
      minutes: number;
      extra?: Record<string, PhoneItemExtra>;
      staged?: string[];
    }
  | { e: "stage.add"; now: number; row: StagedRow }
  | { e: "stage.ready"; now: number; id: string; type: FileType; size: number }
  | { e: "stage.remove"; now: number; id: string }
  | { e: "derivedReady"; now: number; ref: string; derived: DerivedFlags; extra: PhoneItemExtra }
  | { e: "derivedHeld"; now: number; ref: string; held: Held }
  | { e: "derivedQueued"; now: number; ref: string }
  | { e: "started"; now: number; cause: "fetch_refused" | "fo_fallback" } // a hint the Screen object saw
  | { e: "open.click"; now: number; minutes: number } // the Open button on a guest offer
  | { e: "launched"; now: number; mode: OpenMode }
  | { e: "fetched"; now: number }
  | { e: "control"; now: number; from: Sender; seq: number; shown: Shown; base?: number } // the phone's remote, or the screen's own tap; base: the v of the screen's last view
  | { e: "seen"; now: number; base: number } // the screen drew the view with this v
  | { e: "link.open"; now: number; item: string } // the phone asks the screen to open a link item
  | { e: "link.opened"; now: number; n: number; opened: boolean; refused?: true } // the screen's answer to ask `n`
  | { e: "length"; now: number; seconds: number; maxMinutes: number } // the phone sets the end; maxMinutes: the mode's cap
  | { e: "fallback"; now: number; mode: LinkPurpose; item: number | null; maxMints: number } // null: the launched item; maxMints: per item, after its first link
  | { e: "cancel"; now: number }
  | { e: "restart"; now: number }
  | { e: "end"; now: number; by: "phone" | "screen" | "system" | "account" } // account: endFromOwner
  | { e: "socket"; now: number; open: number } // open socket count
  | { e: "timer"; now: number };

export type AuditType =
  | "claimed"
  | "approved"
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
    uploadAt: null,
    offerAt: null,
    endedAt: null,
    endReason: null,
    closeAt: closeAtFor(0, now, cfg),
    sockets: 0,
    v: 0,
  };
}

/** One event applied: a changed machine counts it in `v`; a no-op returns the machine itself. */
export function transition(m: Machine, ev: Event, cfg: MachineConfig): Step {
  const step = apply(m, ev, cfg);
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
      return approve(m, ev);
    case "stage.add":
      return stageAdd(m, ev);
    case "stage.ready":
      return stageReady(m, ev);
    case "stage.remove":
      return stageRemove(m, ev);
    case "open.click":
      return openClick(m, ev);
    case "fallback":
      return fallback(m, ev);
    case "derivedReady":
      return derivedReady(m, ev);
    case "derivedHeld":
      return derivedHeld(m, ev);
    case "derivedQueued":
      return derivedQueued(m, ev);
    case "control":
      return control(m, ev);
    case "seen":
      return seen(m, ev);
    case "link.open":
      return linkOpen(m, ev);
    case "link.opened":
      return linkOpened(m, ev);
    case "length":
      return length(m, ev, cfg);
    case "launched":
      return launched(m, ev);
    case "fetched":
      return fetched(m, ev);
    case "started":
      return started(m, ev);
    case "end":
      return end(m, ev, cfg);
  }
}

/** Earliest deadline for the single alarm, or null for none. */
export function nextDeadline(m: Machine, cfg: MachineConfig): number | null {
  switch (m.state) {
    case "waiting":
    case "ended":
      return m.closeAt;
    case "claimed":
    case "choosing":
      return m.pairing ? m.pairing.claimedAt + cfg.claimTimeoutSeconds * SECOND : null;
    case "uploading":
      return m.uploadAt;
    case "offered":
      return m.offerAt;
    case "approved":
    case "opening":
    case "open": {
      const ends = m.session?.endsAt ?? null;
      const startBy = m.session?.startBy ?? null;
      return startBy !== null && (ends === null || startBy < ends) ? startBy : ends;
    }
    case "closed":
      return null;
  }
}
