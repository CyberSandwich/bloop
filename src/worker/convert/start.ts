// The entry every caller uses to convert a file version: U's upload complete, L's Try Again, P1's guest and demo drops.
// It refuses cheaply and in order (switch, queue, per-day take), claims the version's one run, and hands it to the
// Converter. It never throws: a caller gets `queued`, `exists` or `skipped` with a code, and the row says the same.

import { dayStart } from "../../../public/js/shared/units.js";
import { errorName } from "../cron.ts";
import type { Target } from "../do/converter-schema.ts";
import { GUEST_LIMITS } from "../spend/guest-limits.ts";
import { DAY_HELD, UNSUPPORTED } from "./codes.ts";
import { isExt, KIND_BY_EXT } from "./contract.ts";
import type { ConvertDeps } from "./deps-types.ts";
import { locate, type OwnerKind } from "./keys.ts";
import { deadlineSeconds, PROFILES, type ProfileName } from "./profile.ts";
import {
  claimRun,
  copiesFull,
  type DerivedRow,
  hasRoom,
  markFailed,
  markSkipped,
  mayStart,
  nextQueueFull,
  type Room,
  readRun,
  turnMissed,
} from "./results.ts";

export interface StartRequest {
  ownerKind: OwnerKind;
  /** The library file id, or the guest session id. */
  fileId: string;
  version: number;
  profile: ProfileName;
  /** What the per-day take counts: the user id (library), or the network hash (guest; `demoScope` for demo). */
  scope: string;
  target: Target;
  /**
   * The signed-in account of the owner phone that added a guest file (the pairing's, never a request's): `account_only`
   * admitted it at stage so it converts under it, and its per-day take is the account's (`meterFor`), not the IP's.
   */
  accountId?: string | null;
  /** A user's Try Again on a failed run: a refusal before the run is claimed writes nothing to the row. */
  retry?: boolean;
  /**
   * The file paid its day's unit for a run it never got, so none is taken: a start the converter never took (the sweep's
   * retry), or a phone's file whose turn never came (`turnMissed`).
   */
  paid?: boolean;
}

export type StartResult =
  /** A run was handed to the Converter. */
  | { state: "queued" }
  /** A run is already live or done for this version, or it has used its starts: nothing was started. */
  | { state: "exists" }
  /** Nothing ran; `code` says why and is on the row. `gone` (the file is not there) writes no row. */
  | { state: "skipped"; code: string; retryAfterSeconds?: number };

/** Queue caps: queued plus running rows, overall, per user and for public (guest and demo) files. */
const QUEUE_CAPS = { all: 100, user: 5, public: GUEST_LIMITS.queue, publicNetwork: GUEST_LIMITS.netQueue } as const;

/**
 * The converted copies one account may have stored, in times its storage limit: 15 GiB at the standard 5. A slide is
 * kept at three widths, together half a megabyte by estimate, so that is about 30,000 slides, and a video's copies are about
 * as large as the video.
 */
const COPIES_TIMES = 3;

const DEMO_SCOPE = "demo:";
/** A demo screen's scope: kept on the row, so a restart counts it as demo again. */
export const demoScope = (network: string): string => DEMO_SCOPE + network;

/** An account's file, library or a signed-in owner's staged one, counts on the account; any other on its network. */
const meterFor = (req: StartRequest) =>
  req.ownerKind === "library" || req.accountId
    ? "convert_user"
    : req.profile === "demo" || req.scope.startsWith(DEMO_SCOPE)
      ? "convert_demo"
      : "convert_guest";

/**
 * The seconds an account must wait when its conversions crashed as often as a day allows, else null. A take handed
 * straight back (`CRASH_UNITS`): the guard has no other read. A guard that does not answer holds nobody here.
 */
export async function crashWait(spend: ConvertDeps["spend"], userId: string): Promise<number | null> {
  const probe = await spend.take("convert_user_fault", 1, userId);
  if (!probe.ok) return probe.reason === "cap_hit" ? probe.retryAfterSeconds : null;
  await spend.refund(probe.ticket);
  return null;
}

/**
 * The code the switches refuse a run with now, or null; at start and again in the run (convert/runner.ts). A video is
 * converted for an account alone, whatever they say: one holds more than a network's whole day of the guests' seconds.
 * `account_only` stops any other file of a guest's own too.
 */
export function switchRefusal(
  gates: { convert: string; convertVideo: string },
  r: { ownerKind: OwnerKind; profile: ProfileName; byOwner: boolean },
  kind: string | undefined,
): "video_off" | "off" | "account_only" | null {
  const noAccount = r.ownerKind === "guest" && !r.byOwner;
  if (kind === "video" && (noAccount || r.profile === "demo" || gates.convertVideo === "off")) return "video_off";
  if (gates.convert === "off") return "off";
  return gates.convert === "account_only" && noAccount && r.profile === "full" ? "account_only" : null;
}

const roomFor = (req: StartRequest, userId: string | null): Room => ({
  userId,
  all: QUEUE_CAPS.all,
  mine: req.ownerKind === "library" ? QUEUE_CAPS.user : QUEUE_CAPS.public,
  ...(req.ownerKind === "guest" && !req.accountId
    ? { network: { hash: req.scope.replace(DEMO_SCOPE, ""), max: QUEUE_CAPS.publicNetwork } }
    : {}),
});

/** Whether the queue has no place for the file now. A library file's `scope` is its owner. */
export const queueFull = async (deps: ConvertDeps, req: StartRequest): Promise<boolean> =>
  !(await hasRoom(deps.db, req.ownerKind, roomFor(req, req.ownerKind === "library" ? req.scope : null)));

/** A start refused as `busy` is asked for again no sooner than this by a repeated Present; the sweep asks later too. */
const BUSY_PAUSE_MS = 30_000;

/**
 * Why a file whose run stands refused in `row` would be refused again, or null when it may start. It writes nothing, so
 * a call sent again and again costs no row. A day's refusal holds until 00:00 UTC for whoever it counted on: a library
 * file's is always its owner's (`scope`); a phone's file sent from another network asks that network's day.
 */
async function refusedStill(deps: ConvertDeps, req: StartRequest, row: DerivedRow): Promise<string | null> {
  const code = row.error;
  if (row.status !== "skipped" || code === null) return null;
  const owner = req.ownerKind === "library" ? req.scope : null;
  if (code === "busy") return deps.now() - row.updated_at < BUSY_PAUSE_MS ? code : null;
  if (code === "queue_full") return (await queueFull(deps, req)) ? code : null;
  // Deleting files makes room at once, not at midnight.
  if (code === "copies_full" && owner)
    return (await copiesFull(deps.db, owner, deps.quotaBytes, COPIES_TIMES)) ? code : null;
  if ((DAY_HELD as readonly string[]).includes(code)) {
    if (row.updated_at < dayStart(deps.now())) return null;
    const scope = req.accountId ?? req.scope;
    if (owner || (row.guest_user ?? row.guest_scope) === scope) return code;
    const probe = await deps.spend.take(meterFor(req), 1, scope);
    if (!probe.ok) return code;
    await deps.spend.refund(probe.ticket);
    return null;
  }
  const loc = await locate(deps.db, req.ownerKind, req.fileId, req.version);
  const kind = loc && isExt(loc.ext) ? KIND_BY_EXT[loc.ext] : undefined;
  return switchRefusal(await deps.gates(), { ...req, byOwner: !!req.accountId }, kind);
}

/**
 * The start a phone asks for by Present, Add or Complete, a library file's and a phone's own alike. The same request may
 * come any number of times, so only one that can start something writes. A run its converter never started is the
 * sweep's: it has paid, and starts again there for nothing. `starting` runs before a start.
 */
export async function startAsked(
  deps: ConvertDeps,
  req: StartRequest,
  starting?: () => Promise<unknown>,
): Promise<StartResult> {
  const row = await readRun(deps.db, req.fileId, req.version, req.ownerKind);
  if (row && (!mayStart(row) || row.error === "start_failed")) return { state: "exists" };
  const code = row && (await refusedStill(deps, req, row));
  if (code) return { state: "skipped", code };
  await starting?.();
  return startConversion(deps, { ...req, paid: !!row && turnMissed(row) });
}

export async function startConversion(deps: ConvertDeps, req: StartRequest): Promise<StartResult> {
  try {
    return await begin(deps, req);
  } catch (e) {
    deps.log(JSON.stringify({ evt: "convert_start_error", error: errorName(e) }));
    return { state: "skipped", code: "busy" };
  }
}

async function begin(deps: ConvertDeps, req: StartRequest): Promise<StartResult> {
  const gates = await deps.gates();
  if (gates.mode === "off") return { state: "skipped", code: "off" };
  const loc = await locate(deps.db, req.ownerKind, req.fileId, req.version);
  if (!loc) return { state: "skipped", code: "gone" };

  // A library file's owner comes from its row: the queue cap, the per-day take and the progress target never trust a
  // caller's word for whose file this is. A guest file's scope and account are the Screen's (the callers read them from
  // its pairing), kept on the row (`GuestCtx`) for a restart.
  const account = loc.userId ?? req.accountId ?? null;
  const scope = account ?? req.scope;
  const target: Target = loc.userId ? { kind: "library", userId: loc.userId } : req.target;
  const byOwner = !!req.accountId;
  const now = deps.now();
  const runId = deps.newRunId();
  const key = { fileId: req.fileId, version: req.version, runId };
  const claim = (room?: Room) =>
    claimRun(deps.db, {
      fileId: req.fileId,
      version: req.version,
      ownerKind: req.ownerKind,
      runId,
      now,
      room,
      // A person's Try Again counts its starts from the beginning.
      fresh: req.retry,
      guest:
        req.target.kind === "guest" && !loc.userId
          ? { screenRef: req.target.screenRef, scope: req.scope, accountId: req.accountId ?? null }
          : undefined,
    });
  /** Records a refusal on the row: the claim first, so a live run is never overwritten. */
  const refuse = async (code: string, final = false): Promise<StartResult> => {
    // A user's Try Again that is refused leaves the failed row as it is, so the button stays.
    if (req.retry) return { state: "skipped", code };
    if (!(await claim())) return { state: "exists" };
    await (final ? markFailed : markSkipped)(deps.db, key, code, now);
    return { state: "skipped", code };
  };

  if (!isExt(loc.ext)) return refuse(UNSUPPORTED, true);
  const kind = KIND_BY_EXT[loc.ext];
  const switched = switchRefusal(gates, { ...req, byOwner }, kind);
  if (switched) return refuse(switched);
  if (deadlineSeconds(kind, loc.ext, loc.bytes, PROFILES[req.profile]) > deps.leaseMaxSeconds) {
    return refuse("too_large", true);
  }
  // The caps are checked inside the claim's one statement, so racing starts cannot all pass them. A claim that fails
  // is a version that cannot run (a live, done or spent run) unless the queue is full.
  // Read before the claim: a failed lookup then throws with no run claimed.
  const meter = meterFor(req);
  const admin = !!account && (await deps.isAdmin(account));
  const room = roomFor(req, loc.userId);
  if (!(await claim(room))) {
    if (await hasRoom(deps.db, req.ownerKind, room)) return { state: "exists" };
    // A phone's file that has paid still waits for its turn: any other code would lose that it paid (`turnMissed`).
    return refuse(req.paid && req.ownerKind === "guest" ? "busy" : "queue_full");
  }
  const wait = account ? await crashWait(deps.spend, account) : null;
  if (wait !== null) {
    await markSkipped(deps.db, key, "crash_limit", now);
    return { state: "skipped", code: "crash_limit", retryAfterSeconds: wait };
  }
  // The file itself is untouched: it can be opened, downloaded and, where a browser shows its kind, presented.
  if (loc.userId && (await copiesFull(deps.db, loc.userId, deps.quotaBytes, COPIES_TIMES))) {
    await markSkipped(deps.db, key, "copies_full", now);
    return { state: "skipped", code: "copies_full" };
  }
  const taken = req.paid ? ({ ok: true, ticket: undefined } as const) : await deps.spend.take(meter, 1, scope, admin);
  if (!taken.ok) {
    const code = taken.reason === "cap_hit" ? "daily_limit" : "busy";
    await markSkipped(deps.db, key, code, now);
    return { state: "skipped", code, retryAfterSeconds: taken.retryAfterSeconds };
  }
  try {
    const result = await deps.converter(req.fileId, req.version).enqueue({
      runId,
      ownerKind: req.ownerKind,
      target,
      fileId: req.fileId,
      version: req.version,
      profile: req.profile,
      scope,
      byOwner,
      enqueuedAt: now,
    });
    if (result === "busy") throw new Error("the version's Converter holds another run");
  } catch (e) {
    deps.log(JSON.stringify({ evt: "convert_enqueue_failed", error: errorName(e) }));
    // The unit was taken for a run that never started: give it back, or each retry spends another. Only when the row
    // still ends here: a lost enqueue reply may hide a run that did start, and its unit stands. An older guard hands
    // back no ticket.
    if ((await markSkipped(deps.db, key, "busy", now)) && taken.ticket) await deps.spend.refund(taken.ticket);
    return { state: "skipped", code: "busy" };
  }
  return { state: "queued" };
}

/**
 * A library run ended, so the user has a free slot: starts their oldest files a full queue stopped. Never throws; the
 * five-minute sweep is the net for a start this misses. A start that finds the queue full again ends the loop.
 */
export async function startNextQueued(deps: ConvertDeps, userId: string): Promise<void> {
  try {
    for (let tries = 0; tries < QUEUE_CAPS.user; tries++) {
      const next = await nextQueueFull(deps.db, userId);
      if (!next) return;
      const started = await startConversion(deps, {
        ownerKind: "library",
        fileId: next.fileId,
        version: next.version,
        profile: "full",
        scope: userId,
        target: { kind: "library", userId },
      });
      // Several runs may have ended since the last drain, so more than one slot can be free: fill them until the queue is
      // full again. Any other refusal rewrote the row's code, so the next pick is a different file.
      if (started.state === "skipped" && started.code === "queue_full") return;
    }
  } catch (e) {
    deps.log(JSON.stringify({ evt: "convert_drain_error", error: errorName(e) }));
  }
}
