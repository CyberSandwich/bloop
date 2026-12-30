// One Screen object per screen (ADR 0002): the single serialization point for codes, the pairing and
// the timers. It wraps the pure machine; every event is committed synchronously, then its effects run.
// Concurrency rule: async work (hashing, drawing) happens before the check-and-`apply` pair, and
// `apply` commits before its first await, so a credential cannot go stale between check and commit.

import { DurableObject } from "cloudflare:workers";
import { encodeFrame, MAX_FRAME_BYTES } from "../../../public/js/shared/frame.js";
import { IN_SESSION } from "../../../public/js/shared/session.js";
import { secToMs } from "../../../public/js/shared/units.js";
import { phoneFrameIn, screenFrameIn } from "../../shared/contract/requests.ts";
import type {
  ClaimResponse,
  CodeView,
  DerivedFlags,
  ErrorCode,
  FileType,
  LinkPurpose,
  LinkResponse,
  LinkSet,
  MatchResponse,
  Mode,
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
import { demoScope } from "../convert/start.ts";
import type { Env } from "../env.ts";
import { drawCode, drawMatch, newRef, newSecret, parseCredential, randomInt, safeEqual, sha256Hex } from "../ids.ts";
import { type FileItemRef, fileAt, fileById, type ItemDraft, launchIndex } from "../items.ts";
import { heldCode } from "../machine/step.ts";
import {
  createMachine,
  type Event,
  type Machine,
  type MachineError,
  nextDeadline,
  type StagedRow,
  transition,
} from "../machine.ts";
import { ipHash, netHash } from "../routes/common.ts";
import { effectivePolicy } from "../seams/guest-drop/index.ts";
import { purgeGuest } from "../seams/guest-drop/purge.ts";
import { guestDropFor } from "../seams/guest-drop/select.ts";
import { mintBundleLink } from "../seams/open-path/bundle.ts";
import {
  type ClientClass,
  type LinkRecord,
  MAX_AUDITED_IPS,
  mintLink,
  protocolUri,
  readsInRanges,
  refusalSession,
} from "../seams/open-path/links.ts";
import {
  accountEndRedo,
  cookieMismatch,
  ownerEnd,
  type Pinned,
  pinnedUser,
  shownGuestFile,
  shownLibraryFile,
} from "../seams/open-path/lookups.ts";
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
  accountOf,
  type DropSwitches,
  drawChoices,
  type IdemKey,
  isAccountOwner,
  type PairingStore,
  type PhoneInfo,
  type Result,
  type ScreenCreated,
  type StageSession,
  type UsedLink,
} from "../seams/pairing.ts";
import { auditFor, metricsFor } from "../stores.ts";
import { directoryStub, userLibraryStub } from "../stubs.ts";
import { convertGuestDecks } from "../uploads/convert-ready.ts";
import { closeSessionUploads } from "../uploads/guest.ts";
import { multipartOver, type UploadBucket } from "../uploads/multipart.ts";
import { type Meta, maxMinutesOf, phoneView, roomView, screenView } from "../views.ts";
import {
  attempt,
  closeObject,
  type EffectDeps,
  finishCorruptEnd,
  type LostCode,
  noopSeams,
  runEffects,
  type SessionSeams,
} from "./effects.ts";
import { LinkLedger, type Use } from "./ledger.ts";
import { isRecordKey, type Kept, Records } from "./records.ts";
import { CORRUPT_END_KEY, migrate, modulePurge, SCHEMA_KEY, SCHEMA_VERSION } from "./schema.ts";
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
const PING = '{"v":1,"t":"ping"}';
const PONG = '{"v":1,"t":"pong"}';
/** The states a screen's hello may still choose its link origin in: before any link exists (FO-01). */
const ORIGIN_STATES: readonly Machine["state"][] = ["waiting", "claimed", "choosing", "uploading", "offered"];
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
}

/** `next`: the machine the event committed, which outlives `this.m` when the event closed the object. */
type Applied =
  | { ok: true; lost: LostCode; next: Machine; minted: LinkResponse | null }
  | { ok: false; error: MachineError };

type LinkVia = { method: string; client: ClientClass };

const fail = (error: ErrorCode): { ok: false; error: ErrorCode } => ({ ok: false, error });
/** Match keys are one pairing's own: a new claim's pick never replays the last one's answer. */
const matchOwner = (m: Machine | null): string | null => (m?.pairing ? `match:${m.pairing.sessionId}` : null);

export class Screen extends DurableObject<Env> implements PairingStore {
  private meta: Meta | null;
  private m: Machine | null;
  private readonly links: LinkLedger;
  private readonly claiming: Flights<Result<ClaimResponse>> = new Map();
  /** What D1 must still be told, written behind whoever waits (records.ts). */
  private readonly records: Records;
  /** Every frame to a socket goes through it, so a state burst coalesces and nothing passes a held state (O10). */
  private readonly out = new StateCoalescer<WebSocket>({
    keyOf: (ws) => (ws.deserializeAttachment() as SocketAttachment | null)?.id ?? ws,
  });

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.links = new LinkLedger(ctx.storage.kv);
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
    await finishCorruptEnd(this.ctx.storage.kv, { m: this.m, meta, now: Date.now() }, this.deps(), () =>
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
    return {
      ok: true,
      value: { sid: `${input.screenRef}.${secret}`, room: roomView(meta), view: screenView(meta, m, cfg, now) },
    };
  }

  async nextCode(sid: string): Promise<Result<CodeView>> {
    const auth = await this.screenAuth(sid);
    if (!auth.ok) return auth;
    const issued = await this.issueCode();
    if (!issued.ok) return issued;
    const code = this.currentScreenView().code;
    return code ? { ok: true, value: code } : fail("internal");
  }

  /**
   * A claim stores the three choices and answers them, never the match (PAIR-14). With `idem`, the answer is kept for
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
    const match = drawMatch();
    const choices = drawChoices(match, randomInt);
    // A demo screen never carries an account (architecture 4.5), whatever the route resolved.
    const userId = this.meta.mode === "live" ? phone.userId : null;
    const now = Date.now();
    const applied = await this.apply({
      e: "claim",
      now,
      code,
      sessionId: newRef(),
      secretHash,
      match,
      kind: phone.kind,
      userId,
      phoneSession: userId === null ? null : (phone.phoneSession ?? null),
      passHash: phone.passHash,
      choices,
    });
    if (!applied.ok) return applied;
    const meta = this.meta as Meta;
    const answer: ClaimResponse = {
      pid: `${meta.screenRef}.${secret}`,
      room: roomView(meta),
      match: null,
      choices,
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
    const now = Date.now();
    const reported = await this.screenEvent(sid, { e: "control", now, from: "screen", seq, shown, base });
    // The screen's own report is the viewer showing the file: the start of an approved session no app was launched for.
    if (reported.ok && this.m?.state === "approved") return this.screenEvent(sid, { e: "fetched", now });
    return reported;
  }

  async openLink(pid: string, item: string): Promise<Result<PhoneView>> {
    return this.phoneEvent(pid, () => ({ e: "link.open", now: Date.now(), item }));
  }

  async linkOpened(sid: string, n: number, opened: boolean, refused?: true): Promise<Result<ScreenView>> {
    return this.screenEvent(sid, { e: "link.opened", now: Date.now(), n, opened, ...(refused ? { refused } : {}) });
  }

  /** A change that arrives after the end ends the session (the machine's `length`), and says so: `session_ended`. */
  async setLength(pid: string, seconds: number): Promise<Result<PhoneView>> {
    const res = await this.phoneEvent(pid, () => ({
      e: "length",
      now: Date.now(),
      seconds,
      maxMinutes: this.maxMinutes(),
    }));
    return res.ok && res.value.state === "ended" ? fail("session_ended") : res;
  }

  /** `cookieUser` is the route's signed-in user (null signed out); anyone but the pinned one is `pairing_invalid`. */
  async approve(
    pid: string,
    items: ItemDraft[],
    cookieUser: string | null,
    extra?: Record<string, PhoneItemExtra>,
    staged?: string[],
  ): Promise<Result<PhoneView>> {
    return this.phoneEvent(
      pid,
      () => ({
        e: "approve",
        now: Date.now(),
        items,
        minutes: this.sessionMinutes(),
        ...(extra ? { extra } : {}),
        ...(staged ? { staged } : {}),
      }),
      () => (cookieMismatch(this.m, cookieUser) ? "pairing_invalid" : null),
    );
  }

  async stageSession(pid: string, starting?: DropSwitches): Promise<Result<StageSession>> {
    const auth = await this.phoneAuth(pid);
    if (!auth.ok) return auth;
    const { m, meta } = this;
    if (!m || !meta) return fail("screen_gone");
    const p = m.pairing;
    if (!p || !this.phoneMatches(auth.hash)) return fail("pairing_invalid");
    if (m.state === "ended") return fail("session_ended");
    if (m.state !== "claimed" && m.state !== "choosing") return fail("wrong_state");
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
   * Conversion finished for the file with `ref` (L's or V2's caller, object to object: no credential). A ref this
   * session does not hold, or no session, changes nothing.
   */
  async derivedReady(ref: string, derived: DerivedFlags, extra: PhoneItemExtra): Promise<Result<null>> {
    if (!this.m?.session) return { ok: true, value: null };
    const applied = await this.apply({ e: "derivedReady", now: Date.now(), ref, derived, extra });
    return applied.ok || applied.error === "wrong_state" ? { ok: true, value: null } : applied;
  }

  /**
   * The conversion of the file with `ref` ended with no result, for the run's `code` (the same callers and rules as
   * `derivedReady`): a daily hold or any other end.
   */
  async derivedHeld(ref: string, code: string): Promise<Result<null>> {
    if (!this.m?.session) return { ok: true, value: null };
    const held = (DAY_HELD as readonly string[]).includes(code) ? "day" : "failed";
    const applied = await this.apply({ e: "derivedHeld", now: Date.now(), ref, held });
    return applied.ok || applied.error === "wrong_state" ? { ok: true, value: null } : applied;
  }

  /** A held file's conversion started again (the same callers and rules as `derivedHeld`): it reads "Preparing" again. */
  async derivedQueued(ref: string): Promise<Result<null>> {
    if (!this.m?.session) return { ok: true, value: null };
    const applied = await this.apply({ e: "derivedQueued", now: Date.now(), ref });
    return applied.ok || applied.error === "wrong_state" ? { ok: true, value: null } : applied;
  }

  /** The library file the screen shows now, for the reports route only: it is stored server-side and never sent to a client. */
  async shownLibraryFile(): Promise<string | null> {
    return shownLibraryFile(this.m);
  }

  /** As `shownLibraryFile`, for a guest's file. */
  async shownGuestFile(): Promise<string | null> {
    return shownGuestFile(this.m);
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
  async screenView(sid: string, ip: string): Promise<Result<ScreenView>> {
    const auth = await this.screenAuth(sid);
    if (!auth.ok) return auth;
    this.bindLinksUnlessLive(ip);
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
   * which has none. The route asks the source; nothing here carries notes, so no view or frame can.
   */
  async noteItem(
    pid: string,
    id: string,
  ): Promise<Result<{ file: FileItemRef | null; mode: Mode; userId: string | null; phoneSession: string | null }>> {
    const auth = await this.phoneAuth(pid);
    if (!auth.ok) return auth;
    const { m, meta } = this;
    if (!m || !meta) return fail("screen_gone");
    if (!this.phoneMatches(auth.hash) || !m.pairing) return fail("pairing_invalid");
    if (!IN_SESSION.includes(m.state) || !m.session) return fail("wrong_state");
    const item = m.session.items.find((i) => i.id === id);
    if (!item) return fail("file_not_found");
    return {
      ok: true,
      value: {
        file: item.kind === "file" ? item : null,
        mode: meta.mode,
        userId: m.pairing.userId,
        phoneSession: m.pairing.phoneSession ?? null,
      },
    };
  }

  async mintFallback(
    sid: string,
    mode: LinkPurpose,
    item: number | null,
    approvedAt: number,
  ): Promise<Result<LinkResponse>> {
    const auth = await this.screenAuth(sid);
    if (!auth.ok) return auth;
    if (approvedAt !== this.m?.session?.approvedAt) return fail("link_revoked");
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
    const checked = this.links.check(tokenHash, now, limits, this.linkIp(ipHashed).binding);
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
    const used = this.links.use(tokenHash, now, limits, binding);
    if (!used.ok) return this.linkRefused(used, now, via);
    const file = session && fileById(session.items, used.record.itemId);
    if (!file) return fail("link_revoked"); // ended: the file reference is gone with the session
    // PowerPoint's own GET of the launched item is the launch: the screen's `launched` frame is lost when its socket is
    // down. Another item's fetch is none, since `openMode` speaks of the launched one (machine/lists.ts `fallback`).
    const launched = file.id === fileAt(session.items, launchIndex(session.items))?.id;
    if (launched && used.record.purpose === "protocol" && via.client === "office" && via.method === "GET") {
      await this.apply({ e: "launched", now, mode: "protocol" });
    }
    const shown = limits.binding !== "off" && ipMatch !== null;
    if (this.auditsFetch(used.record, shown && ipMatch === false ? ipHashed : null)) {
      this.auditLink(m.pairing.sessionId, now, "link.fetched", {
        purpose: used.record.purpose,
        count: used.record.fetches,
        ...(shown ? { ipMatch } : {}),
        ...via,
      });
    }
    // A bundle read is the page's own viewer: it starts the session only while no app was launched (`approved`), since
    // an app that has not fetched yet must still end as a missed start.
    if (used.record.purpose !== "bundle" || m.state === "approved") await this.apply({ e: "fetched", now });
    return {
      ok: true,
      value: {
        file,
        purpose: used.record.purpose,
        mode: meta.mode,
        userId: m.pairing.userId,
        phoneSession: m.pairing.phoneSession ?? null,
      },
    };
  }

  // ---- WebSockets ---------------------------------------------------------------------------

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response(null, { status: 426 });
    const role: Role = new URL(request.url).pathname.endsWith("/screen/ws") ? "screen" : "phone";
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

    const parsed = screenFrameIn.safeParse(raw);
    if (!parsed.success) return this.drop(ws, 1008, "frame");
    const msg = parsed.data;
    if (msg.t === "ping") return this.out.other(ws, PONG);
    if (msg.t === "hello") return att.authed ? this.drop(ws, 1008, "hello") : this.hello(ws, att, msg.sid, msg.fo);
    if (!att.authed) return this.drop(ws, 1008, "hello");

    const now = Date.now();
    // The ready files a tap approves (D7): their decks start converting here, as an owner's approve route does.
    const accountId = this.m?.pairing ? accountOf(this.m.pairing) : null;
    const tapped =
      msg.t === "open.click" && this.m?.state === "claimed"
        ? (this.m.pairing?.staged.filter((r) => r.ready).map((r) => r.id) ?? [])
        : [];
    const result =
      msg.t === "code.next"
        ? await this.issueCode()
        : msg.t === "open.click"
          ? await this.apply({ e: "open.click", now, minutes: this.sessionMinutes() })
          : msg.t === "seen"
            ? await this.apply({ e: "seen", now, base: msg.base })
            : await this.apply({ e: "launched", now, mode: msg.mode });
    if (!result.ok) this.out.other(ws, encodeFrame({ t: "error", code: result.error, now: Date.now() }));
    else if (tapped.length > 0 && this.m?.session && this.meta) {
      const scope = this.meta.mode === "demo" ? demoScope(att.net) : att.net;
      await convertGuestDecks(this.env, this.ctx, { ids: tapped, screenRef: this.meta.screenRef, scope, accountId });
    }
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
    await this.apply({ e: "timer", now });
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

  private maxMinutes(): number {
    return maxMinutesOf(this.meta?.mode ?? "live", this.config());
  }

  /** The length a session starts with: the default, within the mode's cap. */
  private sessionMinutes(): number {
    return Math.min(this.config().sessionDefaultMinutes, this.maxMinutes());
  }

  private dropMaxBytes(): number {
    const cfg = this.config();
    return this.meta?.mode === "demo" ? cfg.demoGuestMaxBytes : cfg.guestMaxBytes;
  }

  private phoneViewOf(m: Machine): PhoneView | null {
    const limits = {
      dropMaxBytes: this.dropMaxBytes(),
      sessionMaxBytes: this.config().guestSessionMaxBytes,
      maxMinutes: this.maxMinutes(),
    };
    return phoneView(this.meta as Meta, m, Date.now(), limits);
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
    return screenView(this.meta as Meta, this.m as Machine, this.config(), Date.now());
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
    return { ok: true, hash: await sha256Hex(cred.secret) };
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

  /** `refuse` runs after the pid check and before the commit, with no await between, so what it read cannot change. */
  private async phoneEvent(
    pid: string,
    event: () => Event,
    refuse: () => ErrorCode | null = () => null,
  ): Promise<Result<PhoneView>> {
    const auth = await this.phoneAuth(pid);
    if (!auth.ok) return auth;
    const { m: before, meta } = this;
    if (!before || !meta) return fail("screen_gone");
    if (!this.phoneMatches(auth.hash)) return fail("pairing_invalid");
    const refused = refuse();
    if (refused) return fail(refused);
    const applied = await this.apply(event());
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
  private async apply(ev: Event): Promise<Applied> {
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
        modulePurge(this.ctx.storage.kv);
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
    const length = this.config().codeLength;
    for (let draw = 0; draw < MAX_CODE_DRAWS; draw++) {
      const value = drawCode(length);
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
    const now = Date.now();
    const view = role === "screen" ? screenView(meta, m, this.config(), now) : this.phoneViewOf(m);
    if (view) this.out.state(ws, encodeFrame({ t: "state", view }));
    else this.out.other(ws, encodeFrame({ t: "error", code: "pairing_invalid" satisfies ErrorCode, now }));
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
  ): void {
    this.keep({ audit: { sessionId, at, actor: "system", type, detail } });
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
    if (session === m.pairing.sessionId) await this.apply({ e: "started", now, cause: "fetch_refused" });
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
        this.links.add({
          tokenHash: link.tokenHash,
          purpose: link.purpose,
          itemId: file.id,
          item: -1,
          mintedAt: now,
          firstFetchAt: null,
          fetches: 0,
          revoked: false,
          ips: [],
          refused: false,
          sessionId: m.pairing.sessionId,
        });
        const links: LinkSet = {
          protocol: link.purpose === "protocol" ? protocolUri(link.url) : null,
          download: link.purpose === "download" ? link.url : null,
          pdf: link.purpose === "pdf" ? link.url : null,
          view: link.purpose === "view" ? link.url : null,
          ...(link.purpose === "bundle" ? { bundle: link.url } : {}),
        };
        // A bundle is the viewer's own read of an item it already shows: the answer carries it, no `open` frame.
        if (link.purpose !== "bundle") this.sendOpen(item, links);
        this.auditLink(m.pairing.sessionId, now, "link.minted", { purpose: link.purpose });
        return { item, links };
      },
      revokeLinks: async () => void this.links.revokeAll(),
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
  private sendOpen(item: number, links: LinkSet): void {
    const frame = encodeFrame({ t: "open", item, links, now: Date.now() });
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
      seams: { ...noopSeams, ...this.linkSeams(), ...this.guestSeams(), ...this.libraryScreenSeams() },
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
    return due.length === 0 ? null : Math.min(...due);
  }

  private async rearm(): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    const next = this.alarmAt();
    // A poll re-arms to the same time: reading the alarm is free, setting it is a write.
    if (next === null) {
      if (current !== null) await this.ctx.storage.deleteAlarm();
    } else if (current !== next) await this.ctx.storage.setAlarm(next);
  }
}
