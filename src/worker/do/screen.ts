// One Screen object per screen (ADR 0002): the single serialization point for codes, the pairing and
// the timers. It wraps the pure machine; every event is committed synchronously, then its effects run.
// Concurrency rule: async work (hashing, drawing) happens before the check-and-`apply` pair, and
// `apply` commits before its first await, so a credential cannot go stale between check and commit.

import { DurableObject } from "cloudflare:workers";
import type { Tally, Who } from "../../../public/js/modules/contract.js";
import { CODE_LENGTH, PAIR_FIRST } from "../../../public/js/shared/codes.js";
import { presentable } from "../../../public/js/shared/formats.js";
import { encodeFrame, MAX_FRAME_BYTES, PING, PONG } from "../../../public/js/shared/frame.js";
import { IN_SESSION, LIVE_CLAIM } from "../../../public/js/shared/session.js";
import { staged as onStage } from "../../../public/js/shared/stage.js";
import { DAY_MS, secToMs } from "../../../public/js/shared/units.js";
import type { JoinShown, JoinStage, SeatPlay } from "../../shared/contract/join.ts";
import { phoneFrameIn, screenFrameIn } from "../../shared/contract/requests.ts";
import type { SeatAct } from "../../shared/contract/requests-join.ts";
import type {
  ClaimResponse,
  DerivedFlags,
  ErrorCode,
  FileType,
  GameView,
  LinkPurpose,
  LinkResponse,
  LinkSet,
  ListFolder,
  MatchResponse,
  Mode,
  ModuleCommand,
  ModuleSave,
  PhoneItemExtra,
  PhoneView,
  ScreenReport,
  ScreenView,
  ShownCommand,
} from "../../shared/protocol.ts";
import type { AuditEvent } from "../audit.ts";
import { dbOf } from "../auth/db.ts";
import { type Config, configFor } from "../config.ts";
import { cancelConversion } from "../convert/cancel.ts";
import { DAY_HELD } from "../convert/codes.ts";
import { convertDepsFor } from "../convert/deps.ts";
import type { Env } from "../env.ts";
import { drawCode, drawMatch, newRef, newSecret, parseCredential, safeEqual, sha256Hex } from "../ids.ts";
import {
  type FileItemRef,
  fileAt,
  fileById,
  type ItemDraft,
  type ItemRef,
  isFilm,
  launchIndex,
  libraryIdOf,
  type SentLink,
  showOf,
} from "../items.ts";
import { moduleRefusal } from "../machine/control.ts";
import { playsOn } from "../machine/film.ts";
import { draftOf } from "../machine/lists.ts";
import { stageShut, waiting } from "../machine/stage.ts";
import { heldCode, seesPages, sentByGuest } from "../machine/step.ts";
import {
  createMachine,
  type Event,
  type EventOf,
  type Machine,
  type MachineError,
  nextDeadline,
  type StagedRow,
  transition,
} from "../machine.ts";
import { ipHash, netHash } from "../rate-limit.ts";
import { effectivePolicy } from "../seams/guest-drop/index.ts";
import { purgeGuest } from "../seams/guest-drop/purge.ts";
import { guestDropFor } from "../seams/guest-drop/select.ts";
import { mintBundleLink } from "../seams/open-path/bundle.ts";
import {
  type ClientClass,
  type LinkRecord,
  MAX_AUDITED_IPS,
  mintLink,
  newRecord,
  protocolUri,
  readsInRanges,
  refusalSession,
} from "../seams/open-path/links.ts";
import {
  claimSecret,
  type Flights,
  idemPurge,
  idemSave,
  idemStore,
  oneFlight,
  openClaim,
  type SealedClaim,
  sealClaim,
} from "../seams/pairing/idem.ts";
import {
  accountEndRedo,
  cookieMismatch,
  ownerEnd,
  type Pinned,
  type Pressed,
  pinnedUser,
  shownItem,
} from "../seams/pairing/lookups.ts";
import {
  accountOf,
  type DropSwitches,
  type IdemKey,
  isAccountOwner,
  type ModuleStarts,
  type PairingStore,
  type PhoneInfo,
  type Result,
  type ScreenCreated,
  type StageSession,
  type UsedLink,
} from "../seams/pairing.ts";
import { auditFor, metricsFor } from "../stores.ts";
import { directoryStub, userLibraryStub } from "../stubs.ts";
import { closeSessionUploads } from "../uploads/guest.ts";
import { multipartOver, type UploadBucket } from "../uploads/multipart.ts";
import { type Meta, phoneView, roomView, screenView } from "../views.ts";
import {
  type CrowdHost,
  type CrowdRoom,
  crowdNews,
  endCrowd,
  hideCrowd,
  inviteCrowd,
  joinStageOf,
  moveCrowdEnd,
  playCrowd,
  type SeatHost,
  type StageWord,
  stageCrowd,
} from "./crowd-seam.ts";
import {
  attempt,
  closeObject,
  type EffectDeps,
  finishCorruptEnd,
  type LostCode,
  runEffects,
  type SessionSeams,
} from "./effects.ts";
import { LinkLedger, type Use } from "./ledger.ts";
import { ModuleHost, OWNER, seatsOf } from "./modules.ts";
import { isRecordKey, type Kept, Records } from "./records.ts";
import { CORRUPT_END_KEY, type CorruptEnd, migrate, SCHEMA_KEY, SCHEMA_VERSION } from "./schema.ts";
import {
  admit,
  closeLateHellos,
  countAuthed,
  helloBinding,
  holdBinding,
  OPEN,
  StateCoalescer,
  safeSend,
  screensOf,
} from "./sockets.ts";

const HELLO_MS = 5000;
const MAX_CODE_DRAWS = 3;
/** A new screen waits this long for its first code before it hears that it waits, without one. */
const FIRST_CODE_MS = 500;
/** How long a text's new link opens before the text is known to stand on the stage. */
const TEXT_LEAD_MS = 10_000;
/** The states a screen's hello may still choose its link origin in: before any link exists (FO-01). */
const ORIGIN_STATES: readonly Machine["state"][] = ["waiting", ...LIVE_CLAIM];
/** The room's own page, as a module knows it: it sees, and never acts. */
const ROOM: Who = { role: "screen", seat: 0 };
type Role = "screen" | "phone";
interface SocketAttachment {
  /** The coalescer's key (O10); absent on a socket hibernated from before ids were kept, which keys on itself. */
  id?: string;
  role: Role;
  authed: boolean;
  /** Epoch ms by which `hello` must arrive. */
  helloBy: number;
  /** The upgrade's address hash: a screen's becomes the link binding only once `hello` verifies the sid (OPEN-02). */
  ip: string;
  /** The hash of its network (an IPv6 /48), which caps the sockets waiting for their `hello`. */
  net: string;
  /** When `hello` verified: a socket is live from then, or from its last answered ping. */
  helloAt?: number;
  /** A screen's page that can draw modules (`modules=1` in the socket's address). */
  modules?: boolean;
}

/** `next`: the machine the event committed, which outlives `this.m` when the event closed the object. */
type Applied =
  | { ok: true; lost: LostCode; next: Machine; minted: LinkResponse | null }
  | { ok: false; error: MachineError };

type LinkVia = { method: string; client: ClientClass };

const fail = <E extends MachineError>(error: E): { ok: false; error: E } => ({ ok: false, error });
/** Match keys are one pairing's own: a new claim's pick never replays the last one's answer. */
const matchOwner = (m: Machine | null): string | null => (m?.pairing ? `match:${m.pairing.sessionId}` : null);

/** The module on the stage; null: none is there. */
const moduleOn = ({ session }: Machine) => {
  const item = session && onStage(session.items, session.shown);
  return item?.kind === "module" ? item : null;
};

/** Seats of the module on the stage; 0: it has none, or no module is there. */
const seatsOn = (m: Machine) => seatsOf(moduleOn(m)?.module ?? "");

const stageMoved = (was: Machine, next: Machine): boolean => moduleOn(was)?.id !== moduleOn(next)?.id;

/**
 * What an audience may know of the stage. The big screen writes the title over what stands there, and hides it while it
 * presents (viewer.css `.is-presenting`).
 */
const seenOn = (m: Machine): JoinStage | null => {
  const on = moduleOn(m);
  return on && joinStageOf(on, m.session?.shown?.present !== true);
};
/**
 * Whether an audience must hear of a step: another module stands there, or its title came or went. Also at the first turn
 * after a repair put the stage back, which told nobody.
 */
const stageTold = (was: Machine, next: Machine): boolean =>
  stageMoved(was, next) ||
  (!was.session?.shown && !!next.session?.shown) ||
  JSON.stringify(seenOn(was)) !== JSON.stringify(seenOn(next));

/** How many seats must hear of a step: those of a game that moved, came onto the stage or left it; 0: nobody. */
const seatsMoved = (ev: Event, was: Machine, next: Machine): number => {
  if (next.session?.join === undefined) return 0;
  const moved = ev.e === "module" ? ev.changed : stageMoved(was, next);
  return moved ? Math.max(...[was, next].map(seatsOn).map((s) => (s.players ? s.seats : 0))) : 0;
};

export class Screen extends DurableObject<Env> implements PairingStore, CrowdHost, SeatHost {
  private meta: Meta | null;
  private m: Machine | null;
  private readonly links: LinkLedger;
  private readonly modules: ModuleHost;
  private readonly claiming: Flights<Result<ClaimResponse>> = new Map();
  /** What D1 must still be told, written behind whoever waits (records.ts). */
  private readonly records: Records;
  /** When a page of this screen last polled: it has no socket to be heard on. Lost in a sleep, which no poller allows. */
  private polledAt = 0;
  /** Word to the session's crowd, one after another: no turn waits for it, only the owner's next ask for the code. */
  private word: Promise<void> = Promise.resolve();
  /** Every frame to a socket goes through it, so a state burst coalesces and nothing passes a held state (O10). */
  private readonly out = new StateCoalescer<WebSocket>({
    keyOf: (ws) => (ws.deserializeAttachment() as SocketAttachment | null)?.id ?? ws,
  });

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.links = new LinkLedger(ctx.storage.kv);
    this.modules = new ModuleHost(ctx.storage.kv);
    this.records = new Records(ctx.storage.kv, (record, again) =>
      "audit" in record
        ? auditFor(this.env).record(record.audit, again)
        : metricsFor(this.env).record(record.metric, again),
    );
    migrate(ctx.storage.kv);
    this.meta = ctx.storage.kv.get<Meta>("meta") ?? null;
    this.m = ctx.storage.kv.get<Machine>("machine") ?? null;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    // The ended machine is already stored, so nothing needs to wait: the end's effects run from the alarm, now.
    if (ctx.storage.kv.get(CORRUPT_END_KEY) !== undefined) {
      void ctx.blockConcurrencyWhile(() => ctx.storage.setAlarm(Date.now()));
    }
  }

  /** Runs first in the alarm, before its timer can close the object (effects.ts finishCorruptEnd). */
  private async finishCorruptEnd(): Promise<void> {
    const { meta } = this;
    const { kv } = this.ctx.storage;
    // The machine that said whether there is a crowd could not be read: one that is not there does nothing.
    const over = kv.get<CorruptEnd | null>(CORRUPT_END_KEY)?.sessionId;
    if (over) this.tell((env) => endCrowd(env, over));
    await finishCorruptEnd(kv, { m: this.m, meta, now: Date.now() }, this.deps(), () =>
      meta ? directoryStub(this.env).demoRelease(meta.screenRef) : Promise.resolve(),
    );
  }

  // ---- PairingStore -------------------------------------------------------------------------

  async create(input: {
    screenRef: string;
    mode: Meta["mode"];
    roomId: string | null;
  }): Promise<Result<ScreenCreated>> {
    const secret = newSecret();
    const screenSecretHash = await sha256Hex(secret);
    if (this.meta) return fail("wrong_state");
    const now = Date.now();
    const cfg = this.config();
    const meta: Meta = { ...input, screenSecretHash, createdAt: now, linkOrigin: "file" };
    const m = createMachine(input.mode, now, cfg.machine);
    this.meta = meta;
    this.m = m;
    this.ctx.storage.kv.put("meta", meta);
    this.ctx.storage.kv.put("machine", m);
    this.ctx.storage.kv.put(SCHEMA_KEY, SCHEMA_VERSION);
    await this.rearm();
    // The first answer carries the code, so the page shows it without waiting for its socket. Bounded as hello's draw
    // is: one that failed or is late is drawn, or found held, at hello or by the poll.
    let timer: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      attempt("code.next", async () => {
        await this.issueCode();
      }),
      new Promise((done) => {
        timer = setTimeout(done, FIRST_CODE_MS);
      }),
    ]);
    clearTimeout(timer);
    const view = screenView(meta, this.m ?? m, cfg, Date.now());
    return { ok: true, value: { sid: `${input.screenRef}.${secret}`, room: roomView(meta), view } };
  }

  /**
   * A claim is whole at once: the phone lists and approves with no further step (PAIR-14). With `idem`, the answer is kept for
   * the key and every call with it gets the first's answer and pid, not `code_taken` (`oneFlight`): the route's
   * `idemFind` only spares the trip.
   */
  async claim(code: string, phone: PhoneInfo, idem?: IdemKey): Promise<Result<ClaimResponse>> {
    if (!idem) return this.claimOnce(code, phone);
    return oneFlight(this.ctx.storage.kv, this.claiming, idem, Date.now(), {
      run: () => this.claimOnce(code, phone, idem),
      // A row whose pairing has gone answers null, so oneFlight runs the claim as a new one inside the key's flight.
      replay: async (stored) => {
        const opened = await this.openClaimRow(stored);
        return opened ? { ok: true, value: opened } : null;
      },
      conflict: { ok: false, error: "idempotency_key_reused" },
    });
  }

  private async claimOnce(code: string, phone: PhoneInfo, idem?: IdemKey): Promise<Result<ClaimResponse>> {
    if (!this.m || !this.meta) return fail("screen_gone");
    if (phone.kind === "guest" && this.meta.mode === "live") {
      const policy = this.config().guestDrop;
      if (policy === "off") return fail("drop_disabled");
      if (policy === "pass" && !phone.passHash) return fail("pass_required");
    }
    // With a key, the secret is derived from a stored nonce so a replay can answer the same pid without storing it.
    const pepper = this.config().hashPepper;
    const nonce = idem ? newSecret() : null;
    const secret = nonce ? await claimSecret(pepper, nonce) : newSecret();
    const secretHash = await sha256Hex(secret);
    // A demo screen never carries an account (architecture 4.5), nor does a guest's claim, whatever cookie came with it.
    const userId = this.meta.mode === "live" ? accountOf(phone) : null;
    const now = Date.now();
    const applied = await this.apply({
      e: "claim",
      now,
      code,
      sessionId: newRef(),
      secretHash,
      // Shown to nobody; a build before this one, put back, reads it.
      match: drawMatch(),
      kind: phone.kind,
      userId,
      phoneSession: userId === null ? null : (phone.phoneSession ?? null),
      passHash: phone.passHash,
    });
    if (!applied.ok) return applied;
    const meta = this.meta as Meta;
    const answer: ClaimResponse = {
      pid: `${meta.screenRef}.${secret}`,
      room: roomView(meta),
      match: null,
      choices: null,
      mode: meta.mode,
      kind: phone.kind,
      // Auth-first refuses a signed-out owner before the claim (PAIR-15), so no claim ever needs it.
      // transitional: removed in P2 (its last commit: the field goes once a deploy has shipped it false, Q.12)
      needsAuth: false,
      dropMaxBytes: this.dropMaxBytes(),
    };
    // Only while this claim still pairs: an event during apply's awaits may have dropped it, and its purge ran.
    if (idem && nonce && this.m?.pairing?.secretHash === secretHash) {
      idemSave(this.ctx.storage.kv, idem.owner, idem, sealClaim(answer, nonce), now);
    }
    return { ok: true, value: answer };
  }

  /** The first answer stored for a key (idem.ts's `IdemStore.find`), for the route's verdict, its pid derived again. */
  async idemFind(
    owner: string,
    keyHash: string,
    since: number,
  ): Promise<{ bodyHash: string; stored: ClaimResponse } | null> {
    const row = await idemStore<SealedClaim>(this.ctx.storage.kv).find(owner, keyHash, since);
    const stored = row && (await this.openClaimRow(row.stored));
    return row && stored ? { bodyHash: row.bodyHash, stored } : null;
  }

  /** A stored claim answer with its pid derived again, or null unless the current pairing still holds that pid. */
  private async openClaimRow(sealed: unknown): Promise<ClaimResponse | null> {
    if (!this.meta) return null;
    const stored = await openClaim(sealed, this.meta.screenRef, this.config().hashPepper);
    const secret = stored && parseCredential(stored.pid)?.secret;
    if (!stored || !secret) return null;
    // The derivation awaited: answer only a pid the current pairing still holds.
    return this.m?.pairing?.secretHash === (await sha256Hex(secret)) ? stored : null;
  }

  /**
   * The phone's pick (PAIR-14). A wrong pick answers `match_wrong`; a repeat after a right one is a no-op. With
   * `idem`, a right pick's answer is kept for the key, scoped to this pairing (a wrong one drops the pairing and its
   * rows).
   */
  async match(pid: string, choice: string, idem?: Omit<IdemKey, "owner">): Promise<Result<MatchResponse>> {
    const auth = await this.phoneAuth(pid);
    if (!auth.ok) return auth;
    if (!this.m || !this.meta) return fail("screen_gone");
    if (!this.phoneMatches(auth.hash)) return fail("pairing_invalid");
    const owner = matchOwner(this.m);
    const now = Date.now();
    const applied = await this.apply({ e: "match", now, choice });
    if (!applied.ok) return applied;
    if (!this.phoneMatches(auth.hash)) return { ok: false, error: "match_wrong" };
    const view = this.phoneResult(auth.hash);
    if (!view.ok) return view;
    const answer: MatchResponse = { view: view.value };
    if (idem && owner) idemSave(this.ctx.storage.kv, owner, idem, answer, now);
    return { ok: true, value: answer };
  }

  /** The first match answer kept for a key of this pid's pairing, for the route's verdict. */
  async matchIdemFind(
    pid: string,
    keyHash: string,
    since: number,
  ): Promise<{ bodyHash: string; stored: MatchResponse } | null> {
    const auth = await this.phoneAuth(pid);
    const owner = auth.ok && this.phoneMatches(auth.hash) ? matchOwner(this.m) : null;
    return owner ? idemStore<MatchResponse>(this.ctx.storage.kv).find(owner, keyHash, since) : null;
  }

  async listed(pid: string, ids: string[]): Promise<Result<PhoneView>> {
    return this.phoneEvent(pid, () => ({ e: "listed", now: Date.now(), ids }));
  }

  async control(pid: string, { seq, ...shown }: ShownCommand): Promise<Result<PhoneView>> {
    return this.phoneEvent(pid, () => ({ e: "control", now: Date.now(), from: "phone", seq, shown }));
  }

  async reportShown(sid: string, { seq, base, ...shown }: ScreenReport): Promise<Result<ScreenView>> {
    return this.screenEvent(sid, { e: "control", now: Date.now(), from: "screen", seq, shown, base });
  }

  async openLink(pid: string, item: string): Promise<Result<PhoneView>> {
    return this.phoneEvent(pid, () => ({ e: "link.open", now: Date.now(), item }));
  }

  async linkOpened(sid: string, n: number, opened: boolean, refused?: true): Promise<Result<ScreenView>> {
    return this.screenEvent(sid, { e: "link.opened", now: Date.now(), n, opened, ...(refused ? { refused } : {}) });
  }

  /** A change that arrives after the end ends the session (the machine's `length`), and says so: `session_ended`. */
  async setLength(pid: string, seconds: number): Promise<Result<PhoneView>> {
    const res = await this.phoneEvent(pid, () => ({ e: "length", now: Date.now(), seconds }));
    return res.ok && res.value.state === "ended" ? fail("session_ended") : res;
  }

  /** `cookieUser` is the route's signed-in user (null signed out); anyone but the pinned one is `pairing_invalid`. */
  async approve(
    pid: string,
    items: ItemDraft[],
    cookieUser: string | null,
    extra?: Record<string, PhoneItemExtra>,
    staged?: string[],
    starts: ModuleStarts = {},
    folders?: ListFolder[],
    links?: SentLink[],
  ): Promise<Result<PhoneView>> {
    return this.phoneEvent(
      pid,
      () => ({
        e: "approve",
        now: Date.now(),
        items,
        ...(extra ? { extra } : {}),
        ...(staged ? { staged } : {}),
        ...(links ? { links } : {}),
        ...(folders ? { folders } : {}),
      }),
      () => {
        if (cookieMismatch(this.m, cookieUser)) return "pairing_invalid";
        const fresh = !this.m?.session && items.some((i) => i.kind === "module");
        return fresh && !this.drawsModules() ? "screen_outdated" : null;
      },
      (next) => this.openGames(next, starts),
    );
  }

  /** `approve`'s checks for a session that runs; `starts` holds the added modules alone, so no game there starts again. */
  async addItems(
    pid: string,
    items: ItemDraft[],
    cookieUser: string | null,
    extra: Record<string, PhoneItemExtra>,
    starts: ModuleStarts,
    folders: ListFolder[] = [],
    staged: string[] = [],
    links: SentLink[] = [],
  ): Promise<Result<PhoneView>> {
    return this.phoneEvent(
      pid,
      () => ({ e: "add", now: Date.now(), items, extra, folders, staged, links }),
      () => {
        if (cookieMismatch(this.m, cookieUser)) return "pairing_invalid";
        return items.some((i) => i.kind === "module") && !this.drawsModules() ? "screen_outdated" : null;
      },
      (next) => this.openGames(next, starts),
    );
  }

  /** Its game stays with an item that is out, and goes on where it stood. */
  async removeItems(
    pid: string,
    items: string[],
    undo: boolean,
    cookieUser: string | null,
  ): Promise<Result<PhoneView>> {
    return this.phoneEvent(
      pid,
      () => ({ e: "remove", now: Date.now(), items, undo }),
      () => (cookieMismatch(this.m, cookieUser) ? "pairing_invalid" : null),
    );
  }

  private openGames(next: Machine, starts: ModuleStarts): void {
    for (const item of next.session?.items ?? []) {
      const start = item.kind === "module" ? starts[item.ref] : undefined;
      if (item.kind === "module" && start) this.modules.open(item.id, item.module, start);
    }
  }

  /** The act is judged after the pid and before the commit, with no await between, so both write in one step. */
  async moduleAct(
    pid: string,
    { item, ...step }: ModuleCommand,
    { open, text }: { open: boolean; text: boolean },
  ): Promise<Result<PhoneView>> {
    const act = { now: Date.now(), item, seq: step.seq, changed: false, by: "phone" as const };
    const votes = () => this.modules.asked(item)?.open === true;
    let opened = false;
    const done = await this.phoneEvent(
      pid,
      () => ({ e: "module", ...act }),
      () => {
        const refused = !this.m || !open ? "wrong_state" : moduleRefusal(this.m, act);
        const before = votes();
        if (!refused) act.changed = this.modules.take(item, step, OWNER, text);
        opened = !before && votes();
        return refused;
      },
    );
    if (act.changed && this.m && moduleOn(this.m)?.id === item && this.audience(this.m)) {
      this.tellStage();
      if (opened) this.invite();
    }
    return done;
  }

  /** Nobody can answer a vote that has just opened: the code comes up by itself. */
  private invite(): void {
    const id = this.m?.pairing?.sessionId;
    if (!id) return;
    this.tell(async (env) => {
      const now = this.running(id);
      const room = now && !now.session?.join && this.audience(now) && this.roomOf(now);
      if (room) await inviteCrowd(env, room, (shown) => this.joinShown(room, shown));
    });
  }

  /** The module on the stage asks everybody. */
  private audience(m: Machine): boolean {
    const { seats, players } = seatsOn(m);
    return seats > 0 && !players;
  }

  private stageWord(m: Machine): StageWord {
    const on = moduleOn(m);
    return { v: m.v, ...seatsOn(m), asked: on && this.modules.asked(on.id), stage: seenOn(m) };
  }

  async stageNow(sessionId: string): Promise<Result<StageWord>> {
    const m = this.running(sessionId);
    return m ? { ok: true, value: this.stageWord(m) } : fail("screen_gone");
  }

  /** What stands on the stage, for a crowd that there is; read when its turn comes, as every word to it. */
  private tellStage(): void {
    const id = this.m?.pairing?.sessionId;
    if (!id || this.m?.session?.join === undefined) return;
    this.tell(async (env) => {
      const now = this.running(id);
      if (now) await stageCrowd(env, id, this.stageWord(now));
    });
  }

  async seatCount(sessionId: string, item: string, tally: Tally): Promise<Result<StageWord>> {
    const m = this.running(sessionId);
    if (!m) return fail("screen_gone");
    const act = { now: Date.now(), item, seq: 0, changed: false, by: "room" as const };
    const refused = moduleRefusal(m, act);
    if (refused) return fail(refused);
    act.changed = this.modules.count(item, tally);
    const applied = await this.apply({ e: "module", ...act });
    if (!applied.ok) return applied;
    const now = this.running(sessionId);
    return now ? { ok: true, value: this.stageWord(now) } : fail("screen_gone");
  }

  /** What a crowd hangs on: a live session of a signed-in owner whose phone is confirmed, never a demo or a guest's. */
  async crowdRoom(pid: string): Promise<Result<CrowdRoom>> {
    const auth = await this.phoneAuth(pid);
    if (!auth.ok) return auth;
    // A code on its way down is down before it is asked for again.
    await this.word;
    const { m, meta } = this;
    if (!m || !meta) return fail("screen_gone");
    const p = m.pairing;
    if (!p || !this.phoneMatches(auth.hash)) return fail("pairing_invalid");
    if (p.confirmed === false) return { ok: false, error: "match_required" };
    const room = this.roomOf(m);
    return room ? { ok: true, value: room } : fail("wrong_state");
  }

  private roomOf(m: Machine): CrowdRoom | null {
    const p = m.pairing;
    const userId = p && this.meta?.mode === "live" ? accountOf(p) : null;
    const endsAt = IN_SESSION.includes(m.state) ? m.session?.endsAt : null;
    if (!p || !this.meta || userId === null || endsAt == null) return null;
    return { sessionId: p.sessionId, userId, endsAt, screenRef: this.meta.screenRef, ...seatsOn(m) };
  }

  async seatPlay(sessionId: string, seat: number): Promise<Result<SeatPlay>> {
    const m = this.running(sessionId);
    return m ? { ok: true, value: this.playOf(m, seat) } : fail("screen_gone");
  }

  /** As `moduleAct`: judged and written in one step. The crowd says which seat asks; what that seat may do is judged here. */
  async seatAct(sessionId: string, seat: number, { item, seq, act: raw }: SeatAct): Promise<Result<SeatPlay>> {
    const m = this.running(sessionId);
    if (!m) return fail("screen_gone");
    const { seats, players } = seatsOn(m);
    if (moduleOn(m)?.id !== item || !players || seat >= seats) return fail("wrong_state");
    const act = { now: Date.now(), item, seq, changed: false, by: "room" as const };
    const refused = moduleRefusal(m, act);
    if (refused) return fail(refused);
    act.changed = this.modules.take(item, { seq, do: "act", act: raw }, { role: "player", seat });
    const applied = await this.apply({ e: "module", ...act });
    return applied.ok ? this.seatPlay(sessionId, seat) : applied;
  }

  private running(sessionId: string): Machine | null {
    const { m } = this;
    return m?.session && IN_SESSION.includes(m.state) && m.pairing?.sessionId === sessionId ? m : null;
  }

  /** What `seat` sees of the module on the stage, and no more (CROWD-09). */
  private playOf(m: Machine, seat: number): SeatPlay {
    const on = moduleOn(m);
    const { seats, players } = seatsOn(m);
    return { v: m.v, seat, game: on && players && seat < seats ? this.modules.seat(on.id, seat) : null };
  }

  async joinShown(room: Pick<CrowdRoom, "sessionId" | "endsAt">, shown: JoinShown | null): Promise<Result<null>> {
    const { m } = this;
    const { sessionId } = room;
    if (!m?.session || m.pairing?.sessionId !== sessionId) return fail("wrong_state");
    // The stage may have moved since `crowdRoom`, when this session had no crowd to tell.
    const stands = seatsOn(m).seats > 0 ? shown : null;
    if (shown && !stands) this.tell((env) => hideCrowd(env, sessionId));
    const applied = await this.apply({ e: "join", now: Date.now(), shown: stands });
    if (!applied.ok) return applied;
    // So may the end have, by this very step too.
    const endsAt = this.running(sessionId)?.session?.endsAt;
    if (endsAt && endsAt !== room.endsAt) this.tell((env) => moveCrowdEnd(env, sessionId, endsAt));
    if (stands && stands.code !== m.session.join?.code) await this.pauseGame(sessionId, moduleOn(m), "empty");
    return { ok: true, value: null };
  }

  /**
   * The owner's own Pause, in a game with sides: a player would lose time while the stage shows something else, or while a
   * side is free under a new code (`empty`: what was offered before is offered no more). No clock runs: no change.
   */
  private async pauseGame(id: string, on: ReturnType<typeof moduleOn>, act: "pause" | "empty"): Promise<void> {
    if (!on || !seatsOf(on.module).players || !this.running(id)) return;
    const seq = (this.modules.view(on.id, OWNER)?.seq ?? 0) + 1;
    const changed = this.modules.take(on.id, { seq, do: "act", act: { do: act } }, OWNER);
    if (changed) await this.apply({ e: "module", now: Date.now(), item: on.id, seq, changed, by: "room" });
  }

  async stageSession(pid: string, starting?: DropSwitches): Promise<Result<StageSession>> {
    const auth = await this.phoneAuth(pid);
    if (!auth.ok) return auth;
    const { m, meta } = this;
    if (!m || !meta) return fail("screen_gone");
    const p = m.pairing;
    if (!p || !this.phoneMatches(auth.hash)) return fail("pairing_invalid");
    const shut = stageShut(m, Date.now());
    if (shut) return fail(shut);
    if (p.confirmed === false) return { ok: false, error: "match_required" };
    if (meta.mode === "demo" && starting?.demoDrop === "off") return fail("drop_disabled");
    // The policy governs guests only: an owner adds files to its own list.
    const policy = effectivePolicy(null, meta.mode, starting?.guestDrop ?? this.config().guestDrop);
    if (p.kind === "guest" && policy === "off") return fail("drop_disabled");
    if (p.kind === "guest" && policy === "pass" && !p.passHash) return fail("pass_required");
    return {
      ok: true,
      value: {
        sessionId: p.sessionId,
        maxBytes: this.dropMaxBytes(),
        byOwner: isAccountOwner(p),
        accountId: accountOf(p),
        demo: meta.mode === "demo",
      },
    };
  }

  async stageAdd(pid: string, row: StagedRow): Promise<Result<PhoneView>> {
    return this.phoneEvent(pid, () => ({ e: "stage.add", now: Date.now(), row }));
  }

  async stageReady(pid: string, id: string, type: FileType, size: number): Promise<Result<PhoneView>> {
    return this.phoneEvent(pid, () => ({ e: "stage.ready", now: Date.now(), id, type, size }));
  }

  async stageRemove(pid: string, id: string): Promise<Result<PhoneView>> {
    return this.phoneEvent(pid, () => ({ e: "stage.remove", now: Date.now(), id }));
  }

  /**
   * Conversion finished for the file with `ref` (L's or V2's caller, object to object: no credential). A ref that is
   * neither in the session nor among the files added before it changes nothing.
   */
  async derivedReady(ref: string, derived: DerivedFlags, extra: PhoneItemExtra): Promise<Result<null>> {
    return this.converted({ e: "derivedReady", now: Date.now(), ref, derived, extra });
  }

  /**
   * The conversion of the file with `ref` ended with no result, for the run's `code` (the same callers and rules as
   * `derivedReady`): a daily hold or any other end.
   */
  async derivedHeld(ref: string, code: string): Promise<Result<null>> {
    const held = (DAY_HELD as readonly string[]).includes(code) ? "day" : "failed";
    return this.converted({ e: "derivedHeld", now: Date.now(), ref, held });
  }

  /** A held file's conversion started again (the same callers and rules as `derivedHeld`): it reads "Preparing" again. */
  async derivedQueued(ref: string): Promise<Result<null>> {
    return this.converted({ e: "derivedQueued", now: Date.now(), ref });
  }

  private async converted(ev: EventOf<"derivedReady" | "derivedHeld" | "derivedQueued">): Promise<Result<null>> {
    if (!this.m) return { ok: true, value: null };
    const applied = await this.apply(ev);
    return applied.ok || applied.error === "wrong_state" ? { ok: true, value: null } : applied;
  }

  /**
   * The library of `userId` calls its file, module or link `id` by `name` now. Called object to object only, by the member's
   * own library; another member's session, or one that does not hold it, changes nothing.
   */
  async renamed(userId: string, id: string, name: string): Promise<Result<null>> {
    if (this.m?.pairing?.userId !== userId) return { ok: true, value: null };
    const applied = await this.apply({ e: "renamed", now: Date.now(), id, name });
    return applied.ok || applied.error === "wrong_state" ? { ok: true, value: null } : applied;
  }

  /**
   * For the reports route only: the item Report was pressed on (`shownItem`), and what the audience wrote in it that stands
   * on the screen (`words`) or stood there `before` in this session (CROWD-16). One answer, so that all of it is of the same
   * moment, and of the session it names.
   */
  async shownForReport(pressed: Pressed | null) {
    const { item, ...told } = shownItem(this.m, pressed, (id) => this.modules.question(id));
    const { now, before } = item ? this.modules.said(item) : { now: [], before: [] };
    const up = !!this.m && moduleOn(this.m)?.id === item;
    return {
      ...told,
      approvedAt: this.m?.session?.approvedAt ?? null,
      words: up ? now : [],
      before: up ? before : [...before, ...now],
    };
  }

  /** Whom the pairing is pinned to, for the routes' cookie check. */
  async pinnedUser(pid: string): Promise<Result<Pinned>> {
    const auth = await this.phoneAuth(pid);
    if (!auth.ok) return auth;
    const pinned = this.phoneMatches(auth.hash) ? pinnedUser(this.m) : null;
    return pinned ? { ok: true, value: pinned } : fail("pairing_invalid");
  }

  async cancel(pid: string): Promise<Result<PhoneView>> {
    return this.phoneEvent(pid, () => ({ e: "cancel", now: Date.now() }));
  }

  async endFromPhone(pid: string): Promise<Result<PhoneView>> {
    return this.phoneEvent(pid, () => ({ e: "end", now: Date.now(), by: "phone" }));
  }

  async restart(sid: string): Promise<Result<ScreenView>> {
    return this.screenEvent(sid, { e: "restart", now: Date.now() });
  }

  async endFromScreen(sid: string): Promise<Result<ScreenView>> {
    return this.screenEvent(sid, { e: "end", now: Date.now(), by: "screen" });
  }

  /**
   * Ends the session `userId` owns here, as the phone's End would, by "system". Called object to object only (the
   * library's endScreens): no route or frame reaches it, since the caller holds no credential of this screen.
   * Idempotent: no pairing, another owner or an ended session changes nothing.
   */
  async endFromOwner(userId: string, sessionId: string): Promise<Result<null>> {
    const { m, meta } = this;
    const now = Date.now();
    const ev = ownerEnd(m, userId, sessionId, now);
    if (ev) {
      const applied = await this.apply(ev);
      return applied.ok ? { ok: true, value: null } : applied;
    }
    const redo = accountEndRedo(m);
    if (m && meta && redo.length > 0) await runEffects(redo, { meta, prev: m, next: m, now }, this.deps());
    return { ok: true, value: null };
  }

  /**
   * `endFromOwner`, only for a session the sign-in `bySession` started. Its own method: an object still on older code
   * refuses a method it lacks, where it would ignore one more argument and end another sign-in's room.
   */
  async endFromSignIn(userId: string, sessionId: string, bySession: string): Promise<Result<null>> {
    if (this.m?.pairing?.phoneSession !== bySession) return { ok: true, value: null };
    return this.endFromOwner(userId, sessionId);
  }

  /** Polling fallback. With no socket, a poll is also the rotation clock and keeps the screen open. */
  async screenView(sid: string, ip: string, modules = false): Promise<Result<ScreenView>> {
    const auth = await this.screenAuth(sid);
    if (!auth.ok) return auth;
    this.polledAt = Date.now();
    this.bindLinksUnlessLive(ip);
    this.hearModules(modules);
    const code = this.m && heldCode(this.m.codes);
    const due = !code || Date.now() >= code.issuedAt + secToMs(this.config().machine.codeTtlSeconds);
    if (this.m?.state === "waiting" && due) await this.issueCode(); // refused or failed: the next poll asks again
    await this.apply({ e: "socket", now: Date.now(), open: this.openSockets() });
    return { ok: true, value: this.currentScreenView() };
  }

  async phoneView(pid: string): Promise<Result<PhoneView>> {
    const auth = await this.phoneAuth(pid);
    if (!auth.ok) return auth;
    return this.phoneResult(auth.hash);
  }

  /**
   * The item the phone asks speaker notes for, from the session's own list (NOTES-01): its file ref, or null for a link,
   * which has none. The route asks the source; nothing here carries notes, so no view or frame can. `sent`: the asking
   * phone sent the file itself, and may see its pages (`seesPages`). `added`: also a file it has not presented yet, by the
   * id its view carries, for the look before Present.
   */
  async noteItem(
    pid: string,
    id: string,
    added = false,
  ): Promise<
    Result<{
      file: FileItemRef | null;
      sent: boolean;
      mode: Mode;
      userId: string | null;
      phoneSession: string | null;
    }>
  > {
    const asked = await this.phoneItem(pid, id, added);
    if (!asked.ok) return asked;
    const { item, m, meta, pairing } = asked.value;
    return {
      ok: true,
      value: {
        file: item.kind === "file" ? item : null,
        sent: seesPages(m, item),
        mode: meta.mode,
        userId: pairing.userId,
        phoneSession: pairing.phoneSession ?? null,
      },
    };
  }

  /** What Save writes: the game of item `id` as its file's text, and the library file the item came from. */
  async moduleFile(pid: string, id: string): Promise<Result<ModuleSave>> {
    const asked = await this.phoneItem(pid, id);
    if (!asked.ok) return asked;
    const { item, pairing } = asked.value;
    const text = item.kind === "module" && pairing.kind === "owner" ? this.modules.file(id) : null;
    if (item.kind !== "module" || text === null) return fail("file_not_found");
    const changed = this.modules.changed(id);
    return { ok: true, value: { fileId: libraryIdOf(item) ?? "", text, ...(changed && { changed }) } };
  }

  /** An item of the running session, or with `added` a ready file its phone has yet to present, for the phone it is paired with. */
  private async phoneItem(pid: string, id: string, added = false) {
    const auth = await this.phoneAuth(pid);
    if (!auth.ok) return auth;
    const { m, meta } = this;
    if (!m || !meta) return fail("screen_gone");
    if (!this.phoneMatches(auth.hash) || !m.pairing) return fail("pairing_invalid");
    const row = added && waiting(m).find((r) => r.id === id && r.ready);
    if (!row && (!IN_SESSION.includes(m.state) || !m.session)) return fail("wrong_state");
    const item: ItemRef | undefined = row ? { ...draftOf(row), id } : m.session?.items.find((i) => i.id === id);
    if (!item) return fail("file_not_found");
    return { ok: true as const, value: { item, m, meta, pairing: m.pairing } };
  }

  /** Whether the session `sessionId` runs, for the hourly job that closes the rows of those that do not (retention.ts). */
  async sessionRuns(sessionId: string): Promise<boolean> {
    return this.running(sessionId) !== null;
  }

  /**
   * A link to the original of item `id`, for the phone that drives this live session: the signed-in owner's, whose
   * sign-in the route holds to the pinned one, or a guest's for a file it sent itself (PAIR-17). Of the links' own rules it takes the
   * session's end and the fetch cap; it lives shorter, and the screen's address does not bind it.
   */
  async phoneDownload(pid: string, id: string): Promise<Result<{ url: string; file: FileItemRef }>> {
    const asked = await this.phoneItem(pid, id);
    if (!asked.ok) return asked;
    const { item, m, meta, pairing } = asked.value;
    const owner = meta.mode === "live" && isAccountOwner(pairing) && pairing.confirmed !== false;
    if (!owner && !sentByGuest(m, item)) return fail("wrong_state");
    const file = fileById([item], id);
    if (!file) return fail("file_not_found");
    const link = await mintLink(meta.screenRef, file, "download", this.config().origin);
    // Judged after the last wait: the session may have ended meanwhile, and of two asks at once each counts.
    const now = Date.now();
    const endsAt = this.running(pairing.sessionId)?.session?.endsAt;
    // The alarm that ends the session may come late.
    if (endsAt == null || now >= endsAt) return fail("session_ended");
    const { links: limits } = this.config();
    if (this.links.ofPhone(id, now, limits) > limits.maxMints) return fail("rate_limited");
    this.links.add({ ...newRecord(link, id, now, pairing.sessionId), phone: true });
    this.auditLink(pairing.sessionId, now, "link.minted", { purpose: link.purpose }, "phone");
    const pressed = await this.apply({ e: "pressed", now });
    return pressed.ok ? { ok: true, value: { url: link.url, file } } : pressed;
  }

  /**
   * The library's id of each item that is the member's own file, module or saved link, by the item's id (PAIR-21), or of a
   * guest's the id its phone added the file by: for the phone that drives this live session, whose sign-in the route holds
   * to the pinned one. No view or frame carries them.
   */
  async ownItems(pid: string): Promise<Result<Record<string, string>>> {
    const auth = await this.phoneAuth(pid);
    if (!auth.ok) return auth;
    const pairing = this.m?.pairing;
    if (!pairing || !this.phoneMatches(auth.hash)) return fail("pairing_invalid");
    if (this.meta?.mode !== "live") return fail("wrong_state");
    const session = this.running(pairing.sessionId)?.session;
    if (!session) return fail("wrong_state");
    if (session.endsAt === null || Date.now() >= session.endsAt) return fail("session_ended");
    const sent = pairing.kind === "guest" ? pairing.staged : [];
    const own = session.items.flatMap((i) => {
      const id = libraryIdOf(i) ?? sent.find((r) => r.ref === i.ref)?.id;
      return id ? [[i.id, id] as const] : [];
    });
    return { ok: true, value: Object.fromEntries(own) };
  }

  /**
   * The library id of the saved link `item`, for the sign-in that claimed this live session, while it runs (PREVIEW-01): an
   * `<img>` sends no pairing. Null for anyone else, and for an item that is no link or is out.
   */
  async linkFor(who: { userId: string; sessionPublicId: string }, item: string): Promise<string | null> {
    const pairing = this.m?.pairing;
    if (this.meta?.mode !== "live" || !pairing || !isAccountOwner(pairing)) return null;
    if (pairing.userId !== who.userId || pairing.phoneSession !== who.sessionPublicId) return null;
    const session = this.running(pairing.sessionId)?.session;
    // The alarm that ends the session may come late.
    if (session?.endsAt == null || Date.now() >= session.endsAt) return null;
    const link = session.items.find((i) => i.id === item);
    return link?.kind === "link" ? link.ref : null;
  }

  async mintFallback(
    sid: string,
    mode: LinkPurpose,
    place: number | null,
    approvedAt: number,
    id?: string,
  ): Promise<Result<LinkResponse>> {
    const auth = await this.screenAuth(sid);
    if (!auth.ok) return auth;
    if (approvedAt !== this.m?.session?.approvedAt) return fail("link_revoked");
    const item = id === undefined ? place : this.m.session.items.findIndex((i) => i.id === id);
    if (item === -1) return fail("file_not_found");
    const maxMints = this.config().links.maxMints;
    const applied = await this.apply({ e: "fallback", now: Date.now(), mode, item, maxMints });
    if (!applied.ok) return applied;
    return applied.minted ? { ok: true, value: applied.minted } : fail("internal");
  }

  async checkLink(tokenHash: string, ipHashed: string, via: LinkVia): Promise<Result<{ purpose: LinkPurpose }>> {
    const { m } = this;
    if (!m?.pairing) return fail("link_unknown");
    const now = Date.now();
    const { links: limits } = this.config();
    const checked = this.links.check(tokenHash, now, limits, this.linkIp(ipHashed).binding, this.offStage(m, now));
    if (!checked.ok) return this.linkRefused(checked, now, via);
    return { ok: true, value: { purpose: checked.record.purpose } };
  }

  async useLink(tokenHash: string, ipHashed: string, via: LinkVia): Promise<Result<UsedLink>> {
    const { m, meta } = this;
    const session = m?.session;
    if (!m || !meta || !m.pairing) return fail("link_unknown");
    const now = Date.now();
    const { links: limits } = this.config();
    const { ipMatch, binding } = this.linkIp(ipHashed);
    const used = this.links.use(tokenHash, now, limits, binding, this.offStage(m, now));
    if (!used.ok) return this.linkRefused(used, now, via);
    const file = session && fileById(session.items, used.record.itemId);
    if (!file) return fail("link_revoked"); // ended: the file reference is gone with the session
    // PowerPoint's own GET of the launched item is the launch: the screen's `launched` frame is lost when its socket is
    // down. Another item's fetch is none, since `openMode` speaks of the launched one (machine/lists.ts `fallback`).
    const launched = file.id === fileAt(session.items, launchIndex(session.items))?.id;
    if (launched && used.record.purpose === "protocol" && via.client === "office" && via.method === "GET") {
      await this.apply({ e: "launched", now, mode: "protocol" });
    }
    const { phone } = used.record;
    // PowerPoint reads its link itself; whoever else reads that link opens nothing here.
    const app = used.record.purpose === "protocol";
    if (via.method === "GET" && (app ? via.client === "office" : used.record.purpose === "pdf")) {
      await this.apply({ e: "apart", now, item: file.id, app });
    }
    const shown = limits.binding !== "off" && ipMatch !== null && !phone;
    if (this.auditsFetch(used.record, shown && ipMatch === false ? ipHashed : null)) {
      const { purpose, fetches } = used.record;
      const detail = {
        purpose,
        // Of a link read in ranges only the first fetch is counted (ledger.ts `use`).
        ...(readsInRanges(purpose) && fetches > 1 ? {} : { count: fetches }),
        ...(shown ? { ipMatch } : {}),
        ...via,
      };
      this.auditLink(m.pairing.sessionId, now, "link.fetched", detail, phone ? "phone" : "system");
    }
    // A bundle read is the page's own viewer: it starts the session only while no app was launched (`approved`), since
    // an app that has not fetched yet must still end as a missed start. The phone's download says nothing of the screen.
    if (!phone && (used.record.purpose !== "bundle" || m.state === "approved")) await this.apply({ e: "fetched", now });
    return {
      ok: true,
      value: {
        file,
        purpose: used.record.purpose,
        mode: meta.mode,
        userId: m.pairing.userId,
        phoneSession: m.pairing.phoneSession ?? null,
        ...(phone ? { phone } : {}),
      },
    };
  }

  /**
   * A text is shown from its original, so the screen's link to one opens only while that item stands on the stage: one
   * kept from the talk reads nothing once the talk is at another file. Just minted it opens all the same, since the
   * screen asks for it in the same moment as it tells that it has moved there. A link of any kind opens in its own session
   * alone: item ids repeat, and one made as a session ended would open the next one's item.
   */
  private offStage({ session, pairing }: Machine, now: number) {
    return ({ purpose, itemId, mintedAt, sessionId }: LinkRecord): "link_revoked" | null => {
      if (sessionId !== undefined && sessionId !== pairing?.sessionId) return "link_revoked";
      const file = session && purpose !== "download" ? fileById(session.items, itemId) : null;
      if (!session || !file || showOf(file) !== "text" || now < mintedAt + TEXT_LEAD_MS) return null;
      return onStage(session.items, session.shown)?.id === itemId ? null : "link_revoked";
    };
  }

  // ---- WebSockets ---------------------------------------------------------------------------

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response(null, { status: 426 });
    const url = new URL(request.url);
    const role: Role = url.pathname.endsWith("/screen/ws") ? "screen" : "phone";
    // Hash first: from the object check to the accept nothing awaits, so a burst cannot all see one count. Closing
    // clears this.m before its first await (deleteAll), so an upgrade checked after that is refused, and one accepted
    // before it is closed by its loop.
    const cfg = this.config();
    const [ip, net] = [await ipHash(request, cfg), await netHash(request, cfg)];
    if (!this.m) return new Response(null, { status: 410 });
    const now = Date.now();
    // The waiting socket given up for this one (sockets.ts admit): its hello window ends now, and the alarm below
    // closes it as it does any socket that sent no hello.
    const evict = admit(this.openEntries(), role, net, now);
    if (evict) evict.ws.serializeAttachment({ ...evict.att, helloBy: now });
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server, [role]);
    const id = newRef();
    server.serializeAttachment({
      id,
      role,
      authed: false,
      helloBy: now + HELLO_MS,
      ip,
      net,
      modules: url.searchParams.get("modules") === "1",
    } satisfies SocketAttachment);
    // Only the hello timeout: a bare upgrade is no socket event and never moves the close deadline.
    await this.rearm();
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att || !this.m) return this.drop(ws, 1011, "gone");
    if (typeof message !== "string" || message.length > MAX_FRAME_BYTES) return this.drop(ws, 1008, "frame");
    let raw: unknown;
    try {
      raw = JSON.parse(message);
    } catch {
      return this.drop(ws, 1008, "frame");
    }

    if (att.role === "phone") {
      const parsed = phoneFrameIn.safeParse(raw);
      if (!parsed.success) return this.drop(ws, 1008, "frame");
      if (parsed.data.t === "ping") return this.out.other(ws, PONG);
      if (att.authed) return this.drop(ws, 1008, "hello");
      return this.hello(ws, att, parsed.data.pid);
    }

    // transitional: a page from the release before still sends it; it hears what stands, and nothing is done.
    if (att.authed && (raw as { t?: unknown } | null)?.t === "open.click") return this.sendState(ws, att.role);
    const parsed = screenFrameIn.safeParse(raw);
    if (!parsed.success) return this.drop(ws, 1008, "frame");
    const msg = parsed.data;
    if (msg.t === "ping") return this.out.other(ws, PONG);
    if (msg.t === "hello") return att.authed ? this.drop(ws, 1008, "hello") : this.hello(ws, att, msg.sid, msg.fo);
    if (!att.authed) return this.drop(ws, 1008, "hello");

    const now = Date.now();
    const result =
      msg.t === "code.next"
        ? await this.issueCode()
        : msg.t === "seen"
          ? await this.apply({ e: "seen", now, base: msg.base })
          : await this.apply(msg.t === "closed" ? { e: "closed", now } : { e: "launched", now, mode: msg.mode });
    if (!result.ok) this.out.other(ws, encodeFrame({ t: "error", code: result.error, now: Date.now() }));
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    await this.socketGone(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.socketGone(ws);
  }

  /** A socket that never authed was never counted, so its end changes nothing. */
  private async socketGone(ws: WebSocket): Promise<void> {
    this.out.gone(ws);
    if (!(ws.deserializeAttachment() as SocketAttachment | null)?.authed) return;
    await this.apply({ e: "socket", now: Date.now(), open: this.openSockets(ws) });
  }

  /** Closes a socket we chose to drop: what it held goes first, and its coalescing timer goes with it. */
  private drop(ws: WebSocket, code: number, reason: string): void {
    this.out.closing(ws);
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  override async alarm(): Promise<void> {
    await this.finishCorruptEnd();
    const now = Date.now();
    // Not awaited: a slow D1 must not hold back the session's own deadlines.
    if (this.records.dueAt(now) !== null) this.ctx.waitUntil(this.writeRecords());
    if (!this.m) return;
    closeLateHellos(
      this.ctx.getWebSockets().map((ws) => ({ ws, att: ws.deserializeAttachment() as SocketAttachment | null })),
      now,
    );
    await this.apply({ e: "timer", now, running: this.runsAlone(now) });
  }

  // ---- internals ----------------------------------------------------------------------------

  private config(): Config {
    const result = configFor(this.env);
    if (!result.ok) {
      console.error(`config invalid: ${result.problems.join("; ")}`);
      throw new Error("config invalid");
    }
    return result.config;
  }

  /**
   * A film that plays or a clock that runs on the stage of a screen that is there: a room sits before it, and nobody
   * presses anything. A film that cannot play is reported by the screen as stopped, so one that is gone says nothing;
   * one under black stands still, and one at its end is over (machine/film.ts).
   */
  private runsAlone(now: number): boolean {
    const session = this.m?.session;
    const on = session && onStage(session.items, session.shown);
    const here = Math.max(this.polledAt, ...this.authedScreens().map((s) => s.heardAt));
    if (!on || now - here > this.config().socketSilenceMs) return false;
    if (on.kind === "module") return this.modules.runs(on.id, now);
    if (!isFilm(on) || !session.shown || !playsOn(session.shown, on.kind === "link", now)) return false;
    // One still being converted is a card.
    return on.kind !== "file" || !!on.derived || presentable(on.type, false);
  }

  private dropMaxBytes(): number {
    const cfg = this.config();
    return this.meta?.mode === "demo" ? cfg.demoGuestMaxBytes : cfg.guestMaxBytes;
  }

  private phoneViewOf(m: Machine): PhoneView | null {
    const limits = {
      dropMaxBytes: this.dropMaxBytes(),
      sessionMaxBytes: this.config().guestSessionMaxBytes,
      maxMinutes: this.meta?.mode === "demo" ? this.config().demoMaxMinutes : this.config().sessionMaxMinutes,
      machine: this.config().machine,
    };
    const view = phoneView(this.meta as Meta, m, Date.now(), limits);
    return view && { ...view, ...this.game(m, OWNER), ...this.changes(m) };
  }

  /** When each game of the session last changed, for a phone that can save them: a signed-in owner's. */
  private changes(m: Machine): Pick<PhoneView, "changed"> {
    if (this.meta?.mode !== "live" || m.pairing?.kind !== "owner") return {};
    const changed = (m.session?.items ?? []).flatMap(({ kind, id }) => {
      const at = kind === "module" && this.modules.changed(id);
      return at ? [[id, at] as const] : [];
    });
    return changed.length ? { changed: Object.fromEntries(changed) } : {};
  }

  /** The game of the module on the stage, and of no other: what a view carries of the modules. */
  private game(m: Machine, who: Who): { game?: GameView } {
    const item = m.session && onStage(m.session.items, m.session.shown);
    const game = item?.kind === "module" ? this.modules.view(item.id, who) : null;
    return game ? { game } : {};
  }

  /** The link binding (OPEN-02): the address of a screen that proved its sid, by socket `hello` or by poll. */
  private bindLinksTo(ip: string): void {
    if (this.ctx.storage.kv.get("screenIp") !== ip) this.ctx.storage.kv.put("screenIp", ip);
  }

  private openEntries(excluding?: WebSocket): { ws: WebSocket; att: SocketAttachment | null }[] {
    return this.ctx
      .getWebSockets()
      .filter((w) => w !== excluding && w.readyState === OPEN)
      .map((ws) => ({ ws, att: ws.deserializeAttachment() as SocketAttachment | null }));
  }

  private openAttachments(excluding?: WebSocket): (SocketAttachment | null)[] {
    return this.openEntries(excluding).map((e) => e.att);
  }

  /**
   * Proof of the sid, by `hello` or by poll, moves the link binding (OPEN-02) unless another authed screen socket still
   * holds it (sockets.ts `helloBinding`), so a leaked sid cannot take it from a lectern that is still talking.
   */
  private bindLinksUnlessLive(ip: unknown, except?: WebSocket): void {
    const bound = helloBinding(ip, this.authedScreens(except), Date.now(), this.config().socketSilenceMs);
    if (bound !== null) this.bindLinksTo(bound);
  }

  /** What the screen's page last said of itself, kept for a time with no socket; written only when it changes. */
  private hearModules(can: boolean): void {
    const { meta } = this;
    if (!meta || !!meta.modules === can) return;
    const { modules: _, ...rest } = meta;
    this.meta = can ? { ...rest, modules: true } : rest;
    this.ctx.storage.kv.put("meta", this.meta);
  }

  /** Whether every page open on this screen can draw a module; with none on a socket, the one that spoke last. */
  private drawsModules(): boolean {
    const open = this.openAttachments().filter((att) => att?.authed && att.role === "screen");
    return open.length > 0 ? open.every((att) => att?.modules) : !!this.meta?.modules;
  }

  /** The open screen sockets whose `hello` verified, with when each was last heard (its hello or an answered ping). */
  private authedScreens(except?: WebSocket): { ip: string; helloAt: number; heardAt: number }[] {
    const entries = this.openEntries(except).map(({ ws, att }) => ({
      att,
      pong: this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0,
    }));
    return screensOf(entries, Date.now());
  }

  private openSockets(excluding?: WebSocket): number {
    return countAuthed(this.openAttachments(excluding));
  }

  private currentScreenView(): ScreenView {
    const m = this.m as Machine;
    return { ...screenView(this.meta as Meta, m, this.config(), Date.now()), ...this.game(m, ROOM) };
  }

  /** The screen's secret half, hashed and compared in constant time. */
  private async screenAuth(sid: string): Promise<{ ok: true } | { ok: false; error: ErrorCode }> {
    if (!this.m || !this.meta) return fail("screen_gone");
    const cred = parseCredential(sid);
    if (!cred || cred.ref !== this.meta.screenRef) return fail("unauthorized");
    const hash = await sha256Hex(cred.secret);
    // Re-read after the await: the object may have closed meanwhile.
    return this.meta && safeEqual(hash, this.meta.screenSecretHash) ? { ok: true } : fail("unauthorized");
  }

  /** Hashes the pairing secret. Matching against the current pairing happens later, at apply time. */
  private async phoneAuth(pid: string): Promise<{ ok: true; hash: string } | { ok: false; error: ErrorCode }> {
    if (!this.m || !this.meta) return fail("screen_gone");
    const cred = parseCredential(pid);
    if (!cred || cred.ref !== this.meta.screenRef) return fail("pairing_invalid");
    const hash = await sha256Hex(cred.secret);
    if (this.phoneMatches(hash)) await this.apply({ e: "heard", now: Date.now() });
    return { ok: true, hash };
  }

  private phoneMatches(hash: string): boolean {
    const stored = this.m?.pairing?.secretHash;
    return stored !== undefined && safeEqual(hash, stored);
  }

  private phoneResult(hash: string): Result<PhoneView> {
    if (!this.m || !this.meta) return fail("screen_gone");
    const view = this.phoneMatches(hash) ? this.phoneViewOf(this.m) : null;
    return view ? { ok: true, value: view } : fail("pairing_invalid");
  }

  /**
   * `refuse` runs after the pid check and before the commit, with no await between, so what it read cannot change;
   * `committed` with a machine that changed, before anyone is told.
   */
  private async phoneEvent(
    pid: string,
    event: () => Event,
    refuse: () => MachineError | null = () => null,
    committed?: (next: Machine) => void,
  ): Promise<Result<PhoneView>> {
    const auth = await this.phoneAuth(pid);
    if (!auth.ok) return auth;
    const { m: before, meta } = this;
    if (!before || !meta) return fail("screen_gone");
    if (!this.phoneMatches(auth.hash)) return fail("pairing_invalid");
    const refused = refuse();
    if (refused) return fail(refused);
    const applied = await this.apply(event(), committed);
    if (!applied.ok) return applied;
    if (this.phoneMatches(auth.hash)) return this.phoneResult(auth.hash);
    // A cancel dropped the pairing. The phone that asked sees its session as ended by cancel.
    const view = this.phoneViewOf({
      ...before,
      state: "ended",
      session: null,
      endReason: "canceled",
      v: applied.next.v,
    });
    return view ? { ok: true, value: view } : fail("pairing_invalid");
  }

  private async screenEvent(sid: string, ev: Event): Promise<Result<ScreenView>> {
    const auth = await this.screenAuth(sid);
    if (!auth.ok) return auth;
    const meta = this.meta as Meta;
    const applied = await this.apply(ev);
    if (!applied.ok) return applied;
    if (this.m) return { ok: true, value: this.currentScreenView() };
    // An end from waiting closed the object and its storage is gone: answer with the closed machine it committed.
    return { ok: true, value: screenView(meta, applied.next, this.config(), Date.now()) };
  }

  /** Commits one event, runs its effects, re-arms the alarm. See the concurrency rule at the top. */
  private async apply(ev: Event, committed?: (next: Machine) => void): Promise<Applied> {
    const { m, meta } = this;
    if (!m || !meta) return fail("screen_gone");
    const step = transition(m, ev, this.config().machine);
    if (!step.ok) return step;
    if (step.next !== m) {
      this.m = step.next;
      this.ctx.storage.kv.put("machine", step.next);
      // In the same synchronous step as the write: a replay must never answer a pid that no longer pairs.
      if ((m.pairing && !step.next.pairing) || (step.next.state === "ended" && m.state !== "ended")) {
        idemPurge(this.ctx.storage.kv);
        this.modules.purge();
      }
      committed?.(step.next);
      const news = crowdNews(ev.e, m, step.next);
      if (news) this.tell(news);
      if (stageTold(m, step.next) || (ev.e === "join" && ev.shown)) this.tellStage();
      const seats = seatsMoved(ev, m, step.next);
      const id = step.next.pairing?.sessionId;
      // Read when its turn comes: of two moves close together the second is told twice, never the first after it.
      if (seats && id) {
        this.tell(async (env) => {
          const now = this.running(id);
          const plays = now ? Array.from({ length: seats }, (_, seat) => this.playOf(now, seat)) : [];
          const played = plays.length > 0 && (await playCrowd(env, id, plays));
          // Only the crowd knows whether anybody has a side.
          if (played && moduleOn(m)?.id !== moduleOn(step.next)?.id) await this.pauseGame(id, moduleOn(m), "pause");
        });
      }
    }
    const running = runEffects(step.effects, { meta, prev: m, next: step.next, now: ev.now }, this.deps());
    // Only on the pairing's end, and before a new code can bring the next phone: a socket opened later is still
    // unauthed, and its hello earns pairing_invalid.
    if (m.pairing && !step.next.pairing) this.closePhoneSockets();
    // A drop back to waiting leaves no code; the screen gets a fresh one at once, not after the files are deleted.
    const dropped = step.next.state === "waiting" && m.state !== "waiting" && !step.next.codes.current;
    const [{ lost, minted }] = await Promise.all([running, dropped ? this.issueCode() : null]);
    const after = this.m;
    if (!after) return { ok: true, lost, next: step.next, minted }; // closed: storage is gone
    // A demo session that ends gives its slot back at once; the screen may go on and show a new code. One
    // that could not be given back runs out by its hold, and the alarm below is armed either way.
    if (meta.mode === "demo" && after.state === "ended" && m.state !== "ended") {
      await attempt("demo.release", () => directoryStub(this.env).demoRelease(meta.screenRef));
    }
    await this.rearm();
    // The start clock just began on a screen whose hello fell back to the main origin: the hint a missed start reads (REL-16).
    if (meta.linkOrigin === "main" && after.session?.startBy != null && m.session?.startBy == null) {
      await this.apply({ e: "started", now: ev.now, cause: "fo_fallback" });
    }
    return { ok: true, lost, next: step.next, minted };
  }

  /** One word to the crowd after another; one that fails is logged, and the next goes all the same. */
  private tell(news: (env: Env) => Promise<void>): void {
    this.word = this.word.then(async () => void (await attempt("crowd.word", () => news(this.env))));
    this.ctx.waitUntil(this.word);
  }

  /** Keeps `record` in this synchronous step, with the alarm that writes it should this object stop first. */
  private keep(record: Kept): void {
    if (!this.records.add(record)) return;
    const due = this.alarmAt();
    if (due !== null) this.ctx.waitUntil(this.ctx.storage.setAlarm(due));
    this.ctx.waitUntil(this.writeRecords());
  }

  private async writeRecords(): Promise<void> {
    await this.records.flush();
    if (this.m) await this.rearm();
    else await this.clearStorage();
  }

  /** A closed object keeps nothing but the records D1 has not taken yet, and the alarm that writes them. */
  private async clearStorage(): Promise<void> {
    const { kv } = this.ctx.storage;
    if (this.records.dueAt(Date.now()) === null) {
      await Promise.all([this.ctx.storage.deleteAlarm(), this.ctx.storage.deleteAll()]);
      return;
    }
    for (const [key] of [...kv.list()]) if (!isRecordKey(key)) kv.delete(key);
    await this.rearm();
  }

  /**
   * Issues a code; on a Directory collision (about 1 in 1e6) draws again. With the Directory out of reach the code before
   * it stands, and the screen asks again at its own pace.
   */
  private async issueCode(): Promise<Applied> {
    for (let draw = 0; draw < MAX_CODE_DRAWS; draw++) {
      const value = drawCode(CODE_LENGTH, PAIR_FIRST);
      const applied = await this.apply({ e: "code.next", now: Date.now(), value });
      if (!applied.ok) return applied;
      await this.apply({ e: applied.lost ? "code.lost" : "code.kept", now: Date.now(), value });
      if (applied.lost !== "collision") return applied;
    }
    return fail("internal");
  }

  private async hello(
    ws: WebSocket,
    att: SocketAttachment,
    credential: string,
    fo?: Meta["linkOrigin"],
  ): Promise<void> {
    let auth: { ok: true } | { ok: false; error: ErrorCode };
    if (att.role === "screen") {
      auth = await this.screenAuth(credential);
    } else {
      const phone = await this.phoneAuth(credential);
      auth = phone.ok && !this.phoneMatches(phone.hash) ? fail("pairing_invalid") : phone;
    }
    if (!auth.ok) {
      safeSend(ws, encodeFrame({ t: "error", code: auth.error, now: Date.now() }));
      return this.drop(ws, 1008, "auth");
    }
    ws.serializeAttachment({ ...att, authed: true, helloAt: Date.now() } satisfies SocketAttachment);
    if (att.role === "screen") {
      this.bindLinksUnlessLive(att.ip, ws);
      this.hearModules(!!att.modules);
      if (fo) this.chooseLinkOrigin(fo);
    }
    await this.apply({ e: "socket", now: Date.now(), open: this.openSockets() });
    // A screen with no code yet hears its first state with the code in it: told before, the code's own frame would be
    // held by the pacing (O10). With no code to be had, or none in time, it hears that it waits, with none.
    const { m } = this;
    let drawn = false;
    let late = false;
    if (att.role === "screen" && m?.state === "waiting" && !heldCode(m.codes)) {
      const timer = setTimeout(() => {
        late = true;
        this.sendState(ws, att.role);
      }, FIRST_CODE_MS);
      await attempt("code.next", async () => {
        const issued = await this.issueCode();
        // A later ask may have replaced this code: then nothing was pushed.
        drawn = issued.ok && !issued.lost && !!this.m && !!heldCode(this.m.codes);
      });
      clearTimeout(timer);
    }
    // After a late one the current state goes again, so the older can never be the last the screen hears.
    if (!drawn || late) this.sendState(ws, att.role);
    await this.rearm();
  }

  /**
   * FO-01: only the screen's verified hello names the origin its links use, and only before approval, so no phone,
   * link request or later hello can move links to another host.
   */
  private chooseLinkOrigin(fo: Meta["linkOrigin"]): void {
    const { meta, m } = this;
    if (!meta || !m || meta.linkOrigin === fo || !ORIGIN_STATES.includes(m.state)) return;
    this.meta = { ...meta, linkOrigin: fo };
    this.ctx.storage.kv.put("meta", this.meta);
  }

  private sendState(ws: WebSocket, role: Role): void {
    const { meta, m } = this;
    if (!meta || !m) return;
    const view = role === "screen" ? this.currentScreenView() : this.phoneViewOf(m);
    if (view) this.out.state(ws, encodeFrame({ t: "state", view }));
    else this.out.other(ws, encodeFrame({ t: "error", code: "pairing_invalid" satisfies ErrorCode, now: Date.now() }));
  }

  private push(to: Role | "both"): void {
    for (const role of ["screen", "phone"] as const) {
      if (to !== "both" && to !== role) continue;
      for (const ws of this.ctx.getWebSockets(role)) {
        const att = ws.deserializeAttachment() as SocketAttachment | null;
        if (att?.authed) this.sendState(ws, role);
      }
    }
  }

  /** A phone socket outlives its pairing only until the next event: close it. */
  private closePhoneSockets(): void {
    for (const ws of this.ctx.getWebSockets("phone")) this.drop(ws, 1000, "done");
  }

  /** Kept, not awaited: whoever asked for the link waits for nothing of this. */
  private auditLink(
    sessionId: string,
    at: number,
    type: "link.minted" | "link.fetched" | "link.refused",
    detail: AuditEvent["detail"],
    actor: AuditEvent["actor"] = "system",
  ): void {
    this.keep({ audit: { sessionId, at, actor, type, detail } });
  }

  /** Whether the fetch came from the screen's address, and the refusal that mismatch earns under `enforce` (OPEN-02). */
  private linkIp(ipHashed: string): { ipMatch: boolean | null; binding: "link_binding_failed" | null } {
    const store = { get: () => this.ctx.storage.kv.get<string>("screenIp"), set: (ip: string) => this.bindLinksTo(ip) };
    const screenIp = holdBinding(this.authedScreens(), Date.now(), store, this.config().socketSilenceMs);
    const ipMatch = screenIp === undefined ? null : screenIp === ipHashed;
    const enforce = this.config().links.binding === "enforce";
    return { ipMatch, binding: enforce && ipMatch === false ? "link_binding_failed" : null };
  }

  /**
   * A player reads a view link in many ranges, and a viewer a bundle link in as many, so a row per range would let one
   * video flood D1 (VID-02): such a link writes its first fetch, and one more per foreign IP hash (`foreign`), up to
   * MAX_AUDITED_IPS. Every other link writes every fetch.
   */
  private auditsFetch(record: LinkRecord, foreign: string | null): boolean {
    if (!readsInRanges(record.purpose) || record.fetches === 1) return true;
    if (foreign === null || record.ips.includes(foreign) || record.ips.length >= MAX_AUDITED_IPS) return false;
    this.links.update(record, { ips: [...record.ips, foreign] });
    return true;
  }

  /** Audits a refusal and records a failure metric; a view or bundle link does so once, since its reader retries every range. */
  private async linkRefused(
    refused: Use & { ok: false },
    now: number,
    via: LinkVia,
  ): Promise<{ ok: false; error: ErrorCode }> {
    const { m, meta } = this;
    const { error, record } = refused;
    if (error === "link_unknown" || !record || !m?.pairing || !meta) return fail(error);
    if (readsInRanges(record.purpose)) {
      if (record.refused) return fail(error);
      this.links.update(record, { refused: true });
    }
    const session = refusalSession(record, m.pairing.sessionId);
    if (session) this.auditLink(session, now, "link.refused", { cause: error, ...via });
    // The likely cause if this session never starts (REL-16); outside a session the machine refuses it, harmlessly.
    if (session === m.pairing.sessionId && !record.phone)
      await this.apply({ e: "started", now, cause: "fetch_refused" });
    const { kind } = m.pairing;
    this.keep({ metric: { at: now, mode: meta.mode, kind, roomId: meta.roomId, name: "failure", cause: error } });
    return fail(error);
  }

  /** Where the screen's bundle links point: the file origin its hello chose (FO-01), else the app's own. */
  private bundleOrigin(meta: Meta): string {
    const { fileOrigin } = this.config().library;
    return meta.linkOrigin === "file" && fileOrigin ? fileOrigin : this.config().origin;
  }

  /** The link seams (seam: open path): mint pushes the link to the screen, revoke kills them all. */
  private linkSeams(): Pick<SessionSeams, "mint" | "revokeLinks"> {
    return {
      mint: async (purpose, item) => {
        const { m, meta } = this;
        const file = m?.session && fileAt(m.session.items, item);
        if (!m?.pairing || !meta || !file) return null;
        const now = Date.now();
        const link =
          purpose === "bundle"
            ? await mintBundleLink(meta.screenRef, this.bundleOrigin(meta))
            : await mintLink(meta.screenRef, file, purpose, this.config().origin);
        this.links.add(newRecord(link, file.id, now, m.pairing.sessionId));
        const links: LinkSet = {
          protocol: link.purpose === "protocol" ? protocolUri(link.url) : null,
          download: link.purpose === "download" ? link.url : null,
          pdf: link.purpose === "pdf" ? link.url : null,
          view: link.purpose === "view" ? link.url : null,
          ...(link.purpose === "bundle" ? { bundle: link.url } : {}),
        };
        // A bundle is the viewer's own read of an item it already shows: the answer carries it, no `open` frame.
        if (link.purpose !== "bundle") this.sendOpen(item, file.id, links);
        this.auditLink(m.pairing.sessionId, now, "link.minted", { purpose: link.purpose });
        return { item, id: file.id, links };
      },
      revokeLinks: async () => this.links.revokeAll(),
    };
  }

  /** The member's UserLibrary keeps the row that lets a sign-out or a deletion end this screen (`endScreens`). */
  private libraryScreenSeams(): Pick<SessionSeams, "screenStarted" | "screenEnded"> {
    return {
      screenStarted: (userId, row) => userLibraryStub(this.env, userId).screenStarted(row),
      screenEnded: (userId, sessionId) => userLibraryStub(this.env, userId).screenEnded(sessionId),
    };
  }

  /** Deletes the guest object at every end of the session (seams/guest-drop/purge.ts). */
  private guestSeams(): Pick<SessionSeams, "purge"> {
    return {
      purge: (input) =>
        purgeGuest(
          {
            drop: guestDropFor(this.env),
            audit: { record: (audit) => this.keep({ audit }) },
            now: Date.now,
            cancelConversion: (fileId) => cancelConversion(convertDepsFor(this.env), fileId, 1, "guest_end"),
            closeUploads: (sessionId, items) =>
              closeSessionUploads(
                dbOf(this.env.DB),
                multipartOver(this.env.GUEST_FILES as unknown as UploadBucket),
                sessionId,
                items,
                Date.now(),
              ),
          },
          input,
        ),
    };
  }

  /** The `open` frame: sent once per mint to the screen sockets, never repeated in `state`. */
  private sendOpen(item: number, id: string, links: LinkSet): void {
    const frame = encodeFrame({ t: "open", item, id, links, now: Date.now() });
    for (const ws of this.ctx.getWebSockets("screen")) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      // A lost one is asked for again on the screen's next view.
      if (att?.authed) this.out.other(ws, frame);
    }
  }

  private deps(): EffectDeps {
    const metrics = metricsFor(this.env);
    return {
      directory: directoryStub(this.env),
      audit: { record: (audit) => this.keep({ audit }) },
      metrics: {
        record: (metric) => this.keep({ metric }),
        activeWeek: (userId, now) => metrics.activeWeek(userId, now),
      },
      recorded: () => this.records.flush(),
      seams: { ...this.linkSeams(), ...this.guestSeams(), ...this.libraryScreenSeams() },
      push: (to) => this.push(to),
      deleteAll: async () => {
        // Gone before the first await, so an upgrade still hashing sees it at its object check (fetch).
        const meta = this.meta;
        this.m = null;
        this.meta = null;
        const release = meta?.mode === "demo" ? () => directoryStub(this.env).demoRelease(meta.screenRef) : null;
        const sockets = this.ctx.getWebSockets();
        for (const ws of sockets) this.out.closing(ws);
        await closeObject(release, sockets, () => this.clearStorage());
      },
    };
  }

  /** One alarm, at the earliest of the machine's deadline, a record to write and any pending hello timeout. */
  private alarmAt(): number | null {
    const times = [this.m && nextDeadline(this.m, this.config().machine), this.records.dueAt(Date.now())];
    // A corrupt end still to finish keeps the alarm due, whatever else re-arms it first.
    if (this.ctx.storage.kv.get(CORRUPT_END_KEY) !== undefined) times.push(Date.now());
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att && !att.authed && ws.readyState === OPEN) times.push(att.helloBy);
    }
    const due = times.filter((t): t is number => t !== null);
    if (due.length > 0) return Math.min(...due);
    // Open with nothing due: once a day the sockets are counted again (`rearm`), since a lost one wakes nobody.
    const since = this.m && this.meta?.createdAt;
    return since == null ? null : since + (Math.floor((Date.now() - since) / DAY_MS) + 1) * DAY_MS;
  }

  private async rearm(): Promise<void> {
    // A socket lost with the object's memory (a deploy, a crash) may never say that it closed. Counted on, it would keep
    // the storage for good, so each step towards the close goes by the sockets there are. Never up: one just closing is
    // out of the count before it is gone.
    if (this.m && this.m.sockets > this.openSockets()) {
      await this.apply({ e: "socket", now: Date.now(), open: this.openSockets() });
      return;
    }
    const current = await this.ctx.storage.getAlarm();
    const next = this.alarmAt();
    // A poll re-arms to the same time: reading the alarm is free, setting it is a write.
    if (next === null) {
      if (current !== null) await this.ctx.storage.deleteAlarm();
    } else if (current !== next) await this.ctx.storage.setAlarm(next);
  }
}
