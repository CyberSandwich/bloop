// The entry every caller uses to convert a file version: U's upload complete, L's Try Again, P1's guest and demo drops.
// It refuses cheaply and in order (switch, queue, per-day take), claims the version's one run, and hands it to the
// Converter. It never throws: a caller gets `queued`, `exists` or `skipped` with a code, and the row says the same.
import type { Target } from "../do/converter-schema.ts";
import { UNSUPPORTED } from "./codes.ts";
import { isExt, KIND_BY_EXT } from "./contract.ts";
import type { ConvertDeps } from "./deps-types.ts";
import { locate, type OwnerKind } from "./keys.ts";
import { deadlineSeconds, PROFILES, type ProfileName } from "./profile.ts";
import { claimRun, hasRoom, markFailed, markSkipped, nextQueueFull, type Room } from "./results.ts";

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
}

export type StartResult =
  /** A run was handed to the Converter. */
  | { state: "queued" }
  /** A run is already live or done for this version, or it has used its starts: nothing was started. */
  | { state: "exists" }
  /** Nothing ran; `code` says why and is on the row. `gone` (the file is not there) writes no row. */
  | { state: "skipped"; code: string; retryAfterSeconds?: number };

/** Queue caps: queued plus running rows, overall, per user and for public (guest and demo) files. */
const QUEUE_CAPS = { all: 100, user: 5, public: 10, publicNetwork: 5 } as const;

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

/** The switch's `account_only` stops a guest's own full conversion; at start and again in the run (convert/runner.ts). */
export const accountOnlyRefuses = (
  convert: string,
  r: { ownerKind: OwnerKind; profile: ProfileName; byOwner?: boolean },
): boolean => convert === "account_only" && r.ownerKind === "guest" && r.profile === "full" && !r.byOwner;

export async function startConversion(deps: ConvertDeps, req: StartRequest): Promise<StartResult> {
  try {
    return await begin(deps, req);
  } catch (e) {
    deps.log(JSON.stringify({ evt: "convert_start_error", error: e instanceof Error ? e.message : "unknown" }));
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
  if (kind === "video" && (req.profile === "demo" || gates.convertVideo === "off")) return refuse("video_off");
  if (gates.convert === "off") return refuse("off");
  if (accountOnlyRefuses(gates.convert, { ...req, byOwner })) return refuse("account_only");
  if (deadlineSeconds(kind, loc.ext, loc.bytes, PROFILES[req.profile]) > deps.leaseMaxSeconds) {
    return refuse("too_large", true);
  }
  // The caps are checked inside the claim's one statement, so racing starts cannot all pass them. A claim that fails
  // is a version that cannot run (a live, done or spent run) unless the queue is full.
  // Read before the claim: a failed lookup then throws with no run claimed.
  const meter = meterFor(req);
  const admin = !!account && (await deps.isAdmin(account));
  const room: Room = {
    userId: loc.userId,
    all: QUEUE_CAPS.all,
    mine: req.ownerKind === "library" ? QUEUE_CAPS.user : QUEUE_CAPS.public,
    ...(req.ownerKind === "guest" && !req.accountId
      ? { network: { hash: req.scope.replace(DEMO_SCOPE, ""), max: QUEUE_CAPS.publicNetwork } }
      : {}),
  };
  if (!(await claim(room)))
    return (await hasRoom(deps.db, req.ownerKind, room)) ? { state: "exists" } : refuse("queue_full");
  const taken = await deps.spend.take(meter, 1, scope, admin);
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
    deps.log(JSON.stringify({ evt: "convert_enqueue_failed", error: e instanceof Error ? e.message : "unknown" }));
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
    deps.log(JSON.stringify({ evt: "convert_drain_error", error: e instanceof Error ? e.message : "unknown" }));
  }
}
