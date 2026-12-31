// The Converter's alarm machine, over injected dependencies so it runs under Node against fakes (the Durable Object
// in do/converter.ts only wires them). One alarm does one bounded unit of work and names the next phase; a throw is
// reserved for infrastructure faults, which the record counts (seam: convert).

import { HOUR_MS, MINUTE_MS, secToMs } from "../../../public/js/shared/units.js";
import type { Db } from "../auth/db.ts";
import { errorName } from "../cron.ts";
import {
  type EnqueueSpec,
  enqueueSpecSchema,
  freshAttempt,
  type Holds,
  holdsOf,
  type JobRecord,
  newRecord,
  type Plan,
  RECORD_KEY,
  readJob,
  type Store,
  writeJob as writeRaw,
} from "../do/converter-schema.ts";
import { CRASH_UNITS } from "../spend/caps.ts";
import type { Spend, Unavailable } from "../spend/client.ts";
import type { TakeRefusal } from "../spend/meters.ts";
import { isOurFault, isRetryable, MAX_ATTEMPTS } from "./codes.ts";
import {
  CHUNK_BYTES,
  CONTAINER_ERRORS,
  isDocument,
  isExt,
  KIND_BY_EXT,
  type StartBody,
  statusSchema,
} from "./contract.ts";
import { ContainerFault, Courier, FILE_CALL_MS } from "./courier.ts";
import { type Located, locate, type OwnerKind, outputKey } from "./keys.ts";
import type { EndState, Notifier } from "./notify.ts";
import { decideGroups, type Group, sha256Hasher } from "./outputs.ts";
import type { ContainerPort } from "./port.ts";
import { containerEnv, deadlineSeconds, instanceFor, meterWeight, PROFILES } from "./profile.ts";
import {
  giveBackAttempt,
  heartbeat,
  markCancelled,
  markFailed,
  markSkipped,
  type Outputs,
  outputsSchema,
  publishDone,
  type RunKey,
  readRun,
  setStage,
  settlePreview,
  startAttempt,
} from "./results.ts";
import { crashWait, switchRefusal } from "./start.ts";
import type { ConvBucket } from "./store-types.ts";
import { deleteRetiredPreview, nextUnit, prepare, putUnit, type StoreEnv } from "./store-units.ts";

export type { ConvBucket };

export interface RunnerDeps {
  store: Store;
  port: ContainerPort;
  spend: Spend;
  db: Db;
  bucket(name: Located["bucket"]): ConvBucket;
  notify: Notifier;
  /** A library run ended: starts the user's next file a full queue stopped. Never throws. */
  drain?(userId: string): Promise<void>;
  /** CONVERT_MODE and the effective `convert` and `convert_video` switches, read per admit. */
  gates(): Promise<{ mode: "off" | "stub" | "on"; convert: string; convertVideo: string }>;
  leaseMaxSeconds: number;
  now(): number;
  /** 0 to 5000: spreads lease waits so one slot opening does not wake every waiter at once. */
  jitterMs(): number;
  sleep(ms: number): Promise<void>;
  /** A transform that errors unless exactly `size` bytes pass: R2 and fetch need a known length. */
  lengthStream(size: number): TransformStream<Uint8Array, Uint8Array>;
  log(line: string): void;
}

const LEASE_WAIT_LIMIT_MS = 30 * MINUTE_MS;
const SHARE_ASK_S = 15;
const BOOT_LIMIT_MS = 90_000;
const HEALTH_WINDOW_MS = 10_000;
const POLL_WINDOW_MS = 25_000;
const MAX_INFRA_ERRORS = 6;
const HEARTBEAT_EVERY_MS = MINUTE_MS;
const CLEANUP_AFTER_MS = HOUR_MS;
const REFUND_AGAIN_MS = MINUTE_MS;
const INPUT_CHUNKS_PER_ALARM = 4;

/**
 * Saves the record unless the run has already ended on disk: a cancel can finish a job while a case that read it
 * earlier is mid-await, and that case's stale copy must not revive it.
 */
async function writeJob(store: Store, j: JobRecord): Promise<void> {
  const cur = await readJob(store).catch(() => null);
  if (cur && cur.runId === j.runId && cur.end && !j.end) return;
  await writeRaw(store, j);
}

type Next =
  | { phase: JobRecord["phase"]; at?: number }
  | { fail: string }
  | { skip: string }
  | { done: true }
  | { cancelled: true }
  /** Another owner holds the row, or a cancel won the race: write nothing more. */
  | { abandon: true };

export type EnqueueResult = "queued" | "duplicate" | "busy";
export type CheckResult = "lost" | "done" | "expired" | "rearmed" | "live";

/** The container's codes this machine passes on; `upload_failed` is the chunks not adding up. */
const mapContainerError = (code: string | null): string =>
  code === "upload_failed"
    ? "input_mismatch"
    : code && (CONTAINER_ERRORS as readonly string[]).includes(code)
      ? code
      : "internal";

const refusalStatus = (status: number): string =>
  status === 413
    ? "too_large"
    : status === 415
      ? "unsupported"
      : status === 422
        ? "input_mismatch"
        : status === 400
          ? "internal"
          : "interrupted";

const kindOf = (ext: string) => KIND_BY_EXT[ext as keyof typeof KIND_BY_EXT];

export class JobRunner {
  private readonly courier: Courier;

  constructor(private readonly d: RunnerDeps) {
    this.courier = new Courier(d.port, d.now);
  }

  // ------------------------------------------------------------------ entry points

  /** Wake-up: an unreadable record destroys the container and fails the row; a live job re-arms its stop. */
  async boot(): Promise<void> {
    let job: JobRecord | null;
    try {
      job = await readJob(this.d.store);
    } catch {
      await this.failUnreadable();
      return;
    }
    if (job && !job.end && job.deadline > 0 && this.d.port.running()) {
      await this.d.port.setInactivity(Math.max(1000, job.deadline - this.d.now()));
    }
  }

  async enqueue(raw: unknown): Promise<EnqueueResult> {
    const spec: EnqueueSpec = enqueueSpecSchema.parse(raw);
    const existing = await this.readSafe();
    if (existing && existing.phase !== "done") return existing.runId === spec.runId ? "duplicate" : "busy";
    if (existing) {
      await this.giveBack(existing);
      await this.d.store.deleteAll();
    }
    await writeJob(this.d.store, newRecord(spec));
    await this.d.store.setAlarm(this.d.now());
    return "queued";
  }

  async cancel(runId: string): Promise<"wrong_run" | "cancelled" | "done"> {
    const j = await this.readSafe();
    if (!j || j.runId !== runId) return "wrong_run";
    if (j.phase === "done" || j.end) return "done";
    await this.finish(j, { state: "cancelled", code: null });
    return "cancelled";
  }

  /** The sweep's question: is this run alive, and if it is stuck, make it move or end. */
  async check(runId: string): Promise<CheckResult> {
    const j = await this.readSafe();
    if (!j || j.runId !== runId) return "lost";
    if (j.phase === "done") return "done";
    if (j.deadline > 0 && this.d.now() >= j.deadline && !j.end) {
      await this.route(j, { fail: "deadline" });
      return "expired";
    }
    if ((await this.d.store.getAlarm()) === null) {
      await this.d.store.setAlarm(this.d.now());
      return "rearmed";
    }
    return "live";
  }

  async alarm(): Promise<void> {
    const j = await this.readSafe();
    if (!j) return;
    if (j.phase === "done") {
      if (!j.secondsTicket && !j.guestTicket) return this.d.store.deleteAll();
      await this.giveBack(j);
      await writeJob(this.d.store, j);
      return this.d.store.setAlarm(this.cleanupAt(j));
    }
    j.infraErrors++;
    await writeJob(this.d.store, j);
    if (j.infraErrors > MAX_INFRA_ERRORS && !j.end) return this.route(j, { fail: "interrupted" });
    if (j.phase !== "finish" && j.deadline > 0 && this.d.now() >= j.deadline)
      return this.route(j, { fail: "deadline" });
    this.courier.limitAt = j.deadline > 0 && j.phase !== "finish" ? j.deadline : null;
    return this.route(j, await this.cases[j.phase](j));
  }

  // ------------------------------------------------------------------ routing and the end

  private async readSafe(): Promise<JobRecord | null> {
    try {
      return await readJob(this.d.store);
    } catch {
      await this.failUnreadable();
      return null;
    }
  }

  private key = (j: JobRecord): RunKey => ({ fileId: j.fileId, version: j.version, runId: j.runId });
  private jobId = (j: JobRecord): string => `${j.fileId}_v${j.version}_a${j.attempt}`;
  private located = (j: JobRecord): Promise<Located | null> =>
    locate(this.d.db, j.ownerKind as OwnerKind, j.fileId, j.version);

  /** True while this run still owns the record: not cancelled, not replaced. */
  private async mine(j: JobRecord): Promise<boolean> {
    const cur = await this.readSafe();
    return !!cur && cur.runId === j.runId && cur.attempt === j.attempt && !cur.end && cur.phase !== "done";
  }

  /** Writes the case's changes and arms the next alarm, unless a cancel or another run got there first. */
  private async route(j: JobRecord, next: Next): Promise<void> {
    const cur = await this.readSafe();
    if (!cur || cur.runId !== j.runId || cur.phase === "done" || (cur.end && j.phase !== "finish")) return;
    if ("abandon" in next) return;
    if ("phase" in next) {
      j.infraErrors = 0;
      j.phase = next.phase;
      await writeJob(this.d.store, j);
      await this.d.store.setAlarm(next.at ?? this.d.now());
    } else if ("fail" in next) await this.fail(j, next.fail);
    else if ("skip" in next) await this.finish(j, { state: "skipped", code: next.skip });
    else if ("cancelled" in next) await this.finish(j, { state: "cancelled", code: null });
    else await this.finish(j, { state: "done", code: null });
  }

  /** A retryable code gets one new container while the version has starts left; anything else ends the run. */
  private async fail(j: JobRecord, code: string): Promise<void> {
    if (j.preview === "storing" && (await this.previewCommitted(j))) {
      // The early publish committed and this record never learned it: the 720p is published.
      j.preview = "stored";
      j.plan = null;
      j.unit = 0;
    }
    // A published 720p is never thrown away for a retry: the full encode is best-effort, so its failure ends the run.
    if (!isRetryable(code) || j.attempt >= MAX_ATTEMPTS || j.end || j.preview === "stored") {
      await this.finish(j, { state: "failed", code });
      return;
    }
    await this.releaseAttempt(j);
    await this.deleteWritten(j);
    j.attempt++;
    Object.assign(j, freshAttempt(), { phase: "lease" } satisfies Partial<JobRecord>);
    await writeJob(this.d.store, j);
    await setStage(this.d.db, this.key(j), "waiting", this.d.now());
    await this.d.store.setAlarm(this.d.now());
  }

  /** Destroys the container, releases the lease and refunds the seconds the run did not use. Safe to repeat. */
  private async releaseAttempt(j: JobRecord): Promise<void> {
    // A container that will not die must not hold the lease hostage, nor be forgotten: release and refund, then throw
    // so the alarm retries the destroy.
    let stuck: unknown;
    try {
      await this.d.port.destroy();
    } catch (e) {
      stuck = e;
      this.d.log(JSON.stringify({ evt: "convert_destroy_failed", error: errorName(e) }));
    }
    if (j.leaseId && !j.released) {
      await this.d.spend.release(j.leaseId);
      j.released = true;
      await writeJob(this.d.store, j);
    }
    if (j.secondsTicket || j.guestTicket) {
      await this.giveBack(j, this.unused(j));
      await writeJob(this.d.store, j);
    }
    if (stuck) throw stuck;
  }

  private unused = (h: Holds): number => h.secondsTaken - Math.ceil(((this.d.now() - h.takenAt) / 1000) * h.weight);

  /**
   * Gives back up to `unused` of each ticket's seconds. Refund first, then forget the ticket: the guard honors each one
   * once, so a repeat after a fault is harmless and a lost refund never is. One the guard did not answer for is kept, for
   * what it is still owed.
   */
  private async giveBack(j: Holds, unused = Number.POSITIVE_INFINITY): Promise<void> {
    for (const held of ["secondsTicket", "guestTicket"] as const) {
      const ticket = j[held];
      if (!ticket) continue;
      const n = Math.min(ticket.n, unused);
      const settled = n <= 0 || (await this.d.spend.refund(ticket, n));
      if (settled) j[held] = null;
      else ticket.n = n;
    }
  }

  /** The one end: every path (done, failed, skipped, cancelled) comes here, and each step may run again. */
  private async finish(j: JobRecord, end: NonNullable<JobRecord["end"]>): Promise<void> {
    if (!j.end && j.preview === "stored" && (end.state === "failed" || end.state === "skipped")) {
      // The 720p is published and playable, so a full encode that ends badly is a log line, never a user's error.
      this.d.log(JSON.stringify({ evt: "convert_full_encode_ended", state: end.state, code: end.code }));
      end = { state: "done", code: null };
    }
    j.end ??= end;
    j.phase = "finish";
    await writeJob(this.d.store, j);
    await this.releaseAttempt(j);
    let e = j.end;
    const now = this.d.now();
    if (e.state === "done" && j.preview === "stored") {
      if (await this.settled(j, now)) await this.dropUnpublished(j);
      else {
        // The row is no longer ours (a cancel or a replacement got there first): nothing was published to keep.
        e = j.end = { state: "cancelled", code: null };
        await writeJob(this.d.store, j);
      }
    }
    if (e.state === "failed") await markFailed(this.d.db, this.key(j), e.code ?? "internal", now);
    else if (e.state === "skipped") await markSkipped(this.d.db, this.key(j), e.code ?? "busy", now);
    else if (e.state === "cancelled") await markCancelled(this.d.db, j.fileId, j.version, now, j.runId);
    if ((e.state === "done" || e.state === "failed") && !j.recorded) {
      // Flag first: a repeat of this step after a later fault must not count the run twice (the breaker reads the rate).
      j.recorded = true;
      await writeJob(this.d.store, j);
      await this.d.spend.record(e.state === "done" ? "conversion_done" : "conversion_failed", 1);
      // A start the converter never took is tried again by the sweep: counted toward the trip, one waiting file would
      // count at every try and an outage would turn conversion off until the owner reset it.
      if (e.state === "failed" && e.code !== "start_failed" && isOurFault(e.code)) {
        // Past its day's crashes an account adds none to the breaker's rate: its files that already ran when it got
        // there still end, and the breaker is about everyone's conversions.
        const account = j.ownerKind === "library" || !!j.byOwner;
        if (!account || (await crashWait(this.d.spend, j.scope)) === null)
          await this.d.spend.record("conversion_fault", 1);
        if (account) await this.d.spend.record("convert_user_fault", CRASH_UNITS, j.scope);
      }
    }
    await this.d.notify.terminal(j.target, j.fileId, j.version, e.state as EndState, e.code);
    if (e.state !== "done") await this.deleteWritten(j);
    // The row is terminal, so its slot is free: the user's next waiting file starts now, not at the next sweep.
    if (j.target.kind === "library") await this.d.drain?.(j.target.userId);
    j.phase = "done";
    await writeJob(this.d.store, j);
    await this.d.store.setAlarm(this.cleanupAt(j));
  }

  /** When an ended run's record goes; sooner while seconds are still owed, to ask the guard again. */
  private cleanupAt = (j: JobRecord): number =>
    this.d.now() + (j.secondsTicket || j.guestTicket ? REFUND_AGAIN_MS : CLEANUP_AFTER_MS);

  /** True when the row is this run's and published: settled now, by an earlier try of this step, or done. */
  private async settled(j: JobRecord, now: number): Promise<boolean> {
    if (await settlePreview(this.d.db, this.key(j), now)) return true;
    const row = await readRun(this.d.db, j.fileId, j.version, j.ownerKind as OwnerKind);
    return row?.run_id === j.runId && (row.status === "done" || (row.status === "ready720" && row.stage === null));
  }

  /** True when the early publish of this run's 720p is in the row. */
  private async previewCommitted(j: JobRecord): Promise<boolean> {
    const row = await readRun(this.d.db, j.fileId, j.version, j.ownerKind as OwnerKind);
    return row?.run_id === j.runId && row.status === "ready720";
  }

  /** Deletes what this run put that the row does not list: a full encode's partial files when only the 720p stands. */
  private async dropUnpublished(j: JobRecord): Promise<void> {
    const loc = await this.located(j);
    const row = await readRun(this.d.db, j.fileId, j.version, j.ownerKind as OwnerKind);
    if (!loc || !row?.outputs) return;
    let listed: Set<string>;
    try {
      const parsed = outputsSchema.parse(JSON.parse(row.outputs));
      listed = new Set(parsed.files.map((f) => outputKey(loc.prefix, f.path)));
    } catch {
      return;
    }
    const stale = j.written.filter((k) => !listed.has(k));
    if (stale.length === 0) return;
    await this.d.bucket(loc.bucket).delete(stale);
    j.written = j.written.filter((k) => listed.has(k));
    await writeJob(this.d.store, j);
  }

  private async failUnreadable(): Promise<void> {
    await this.d.port.destroy().catch(() => undefined);
    const raw = (await this.d.store.get(RECORD_KEY)) as Record<string, unknown> | undefined;
    const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
    const leaseId = str(raw?.leaseId);
    if (leaseId) await this.d.spend.release(leaseId);
    const holds = holdsOf(raw);
    if (holds) await this.giveBack(holds, this.unused(holds));
    const [fileId, runId] = [str(raw?.fileId), str(raw?.runId)];
    const version = typeof raw?.version === "number" ? raw.version : null;
    if (fileId && runId && version !== null) {
      const k = { fileId, version, runId };
      // A ready720 row is playable: only its full encode is lost.
      if (!(await settlePreview(this.d.db, k, this.d.now()))) await markFailed(this.d.db, k, "internal", this.d.now());
    }
    await this.d.store.deleteAll();
  }

  private async deleteWritten(j: JobRecord): Promise<void> {
    if (j.written.length === 0) return;
    const bucket = this.d.bucket(j.ownerKind === "library" ? "LIBRARY" : "GUEST_FILES");
    for (let i = 0; i < j.written.length; i += 1000) await bucket.delete(j.written.slice(i, i + 1000));
    j.written = [];
    j.stored = [];
    await writeJob(this.d.store, j);
  }

  // ------------------------------------------------------------------ the phases

  private cases: Record<JobRecord["phase"], (j: JobRecord) => Promise<Next>> = {
    admit: (j) => this.admit(j),
    lease: (j) => this.lease(j),
    start: (j) => this.start(j),
    health: (j) => this.health(j),
    input: (j) => this.input(j),
    run: (j) => this.run(j),
    store: (j) => this.store(j),
    publish: (j) => this.publish(j),
    finish: async (j) => {
      await this.finish(j, j.end ?? { state: "failed", code: "internal" });
      return { abandon: true };
    },
    done: async () => ({ abandon: true }),
  };

  private async admit(j: JobRecord): Promise<Next> {
    const row = await readRun(this.d.db, j.fileId, j.version, j.ownerKind as OwnerKind);
    if (!row || row.run_id !== j.runId || row.status !== "queued") return { cancelled: true };
    const loc = await this.located(j);
    if (!loc) return { cancelled: true };
    // The one place an extension from a row is checked: every later `kindOf` of this job's ext is a known key.
    if (!isExt(loc.ext)) return { fail: "unsupported" };
    const kind = kindOf(loc.ext);
    const refused = await this.gateRefusal(j, kind);
    if (refused) return { skip: refused };
    if (deadlineSeconds(kind, loc.ext, loc.bytes, PROFILES[j.profile]) > this.d.leaseMaxSeconds)
      return { fail: "too_large" };
    j.sha256 = loc.sha256;
    return { phase: "lease" };
  }

  /** The switches, as they are now: the code to skip with, or null. A retry asks again, so a tripped breaker holds. */
  private async gateRefusal(j: JobRecord, kind: string | undefined): Promise<string | null> {
    const gates = await this.d.gates();
    if (gates.mode === "off") return "off";
    const switched = switchRefusal(gates, j, kind);
    if (switched) return switched;
    // A file queued before its account's last crash asks again here; a guest's own file has no account.
    if ((j.ownerKind === "library" || j.byOwner) && (await crashWait(this.d.spend, j.scope)) !== null)
      return "crash_limit";
    return null;
  }

  private async lease(j: JobRecord): Promise<Next> {
    const loc = await this.located(j);
    if (!loc) return { cancelled: true };
    const seconds = deadlineSeconds(kindOf(loc.ext), loc.ext, loc.bytes, PROFILES[j.profile]);
    // A signed-in owner's file in a room is a member's run: it never waits behind the public's.
    const pool = (j.ownerKind === "library" && j.profile === "full") || j.byOwner ? "convert" : "convert_public";
    // A lease already held (this alarm ran before, then failed after the acquire) is reused, never taken twice.
    if (!j.leaseId || j.released) {
      // Before every new slot, not only a retry's: a wait for one outlasts a switch or the account's last crash.
      const refused = await this.gateRefusal(j, kindOf(loc.ext));
      if (refused) return { skip: refused };
      const got = await this.d.spend.acquire(pool, seconds);
      if (!got.ok) return this.waitForRoom(j, got.retryAfterSeconds);
      j.leaseId = got.leaseId;
      j.released = false;
      await writeJob(this.d.store, j);
    }
    if (!j.secondsTicket) {
      // The meter counts standard-2 seconds, so a second on a larger instance takes more of it.
      j.weight = meterWeight(instanceFor(kindOf(loc.ext)));
      const units = Math.ceil(seconds * j.weight);
      j.secondsTaken = units;
      j.takenAt = this.d.now();
      // Guests' share first: spent, it stops their run before it holds anything of the members' day.
      if (j.ownerKind === "guest" && !j.byOwner && !j.guestTicket) {
        const network = j.scope.replace(/^demo:/, "") || "unknown";
        const share = await this.d.spend.take("guest_container_seconds", units, network);
        if (!share.ok) return this.outOfSeconds(j, share);
        j.guestTicket = { ...share.ticket, meter: "guest_container_seconds" };
      }
      const account = j.ownerKind === "library" || j.byOwner ? j.scope : undefined;
      const taken = await this.d.spend.take("container_seconds", units, account);
      if (!taken.ok) return this.outOfSeconds(j, taken);
      j.secondsTicket = { ...taken.ticket, meter: "container_seconds" };
      j.deadline = j.takenAt + secToMs(seconds);
    }
    if (!(await this.mine(j))) {
      await this.releaseAttempt(j);
      return { abandon: true };
    }
    return { phase: "start" };
  }

  /** Asks for a slot again in a moment, for as long as a run may wait. */
  private async waitForRoom(j: JobRecord, seconds: number): Promise<Next> {
    if (this.d.now() - j.enqueuedAt > LEASE_WAIT_LIMIT_MS) return { skip: "busy" };
    await setStage(this.d.db, this.key(j), "waiting", this.d.now());
    return { phase: "lease", at: this.d.now() + secToMs(seconds) + this.d.jitterMs() };
  }

  private async outOfSeconds(j: JobRecord, refused: TakeRefusal | Unavailable): Promise<Next> {
    await this.releaseAttempt(j);
    if (refused.reason === "unavailable") return { skip: "busy" };
    // Running files, the account's own or everyone's, hold more than they will use: what they give back may be enough.
    if (refused.held) return this.waitForRoom(j, SHARE_ASK_S);
    return { skip: refused.period === "month" ? "month_budget" : "daily_budget" };
  }

  private async start(j: JobRecord): Promise<Next> {
    const loc = await this.located(j);
    if (!loc) return { cancelled: true };
    if (this.d.port.running()) await this.d.port.destroy();
    if (!(await startAttempt(this.d.db, this.key(j), this.d.now()))) {
      const row = await readRun(this.d.db, j.fileId, j.version, j.ownerKind as OwnerKind);
      if (row?.run_id !== j.runId || row.attempts < MAX_ATTEMPTS) return { cancelled: true };
      // The version used its starts in earlier runs: end this one for good.
      j.attempt = MAX_ATTEMPTS;
      return { fail: "start_failed" };
    }
    try {
      const kind = kindOf(loc.ext);
      this.d.port.start(containerEnv(PROFILES[j.profile], loc.bytes, kind), instanceFor(kind));
      await this.d.port.setInactivity(Math.max(1000, j.deadline - this.d.now()));
    } catch (e) {
      this.d.log(JSON.stringify({ evt: "convert_start_failed", error: errorName(e) }));
      return this.neverStarted(j);
    }
    j.startedAt = this.d.now();
    j.lastStage = "starting";
    if (!(await this.mine(j))) {
      await this.d.port.destroy();
      return { abandon: true };
    }
    return { phase: "health" };
  }

  /** No job began in the container: the file's own count of starts is left as it was. */
  private async neverStarted(j: JobRecord): Promise<Next> {
    await giveBackAttempt(this.d.db, this.key(j));
    return { fail: "start_failed" };
  }

  private async health(j: JobRecord): Promise<Next> {
    const until = this.d.now() + HEALTH_WINDOW_MS;
    for (;;) {
      try {
        const res = await this.courier.call("GET", "/healthz");
        await this.courier.drain(res);
        if (res.ok) {
          await setStage(this.d.db, this.key(j), "upload", this.d.now());
          return { phase: "input" };
        }
      } catch {
        // not up yet
      }
      if (this.d.now() - j.startedAt > BOOT_LIMIT_MS) return this.neverStarted(j);
      if (this.d.now() >= until) return { phase: "health" };
      await this.d.sleep(500);
    }
  }

  /** The original's SHA-256 when its row has none: one streaming read, native digest. */
  private async hashOriginal(loc: Located): Promise<string | null> {
    const obj = await this.d.bucket(loc.bucket).get(loc.originalKey);
    if (!obj) return null;
    const hash = sha256Hasher();
    const reader = obj.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return hash.hex();
      await hash.write(value);
    }
  }

  private async input(j: JobRecord): Promise<Next> {
    const loc = await this.located(j);
    if (!loc) return { cancelled: true };
    if (!this.d.port.running()) return { fail: "interrupted" };
    const bucket = this.d.bucket(loc.bucket);
    const head = await bucket.head(loc.originalKey);
    if (!head) return { fail: "input_missing" };
    if (head.size !== loc.bytes) return { fail: "input_mismatch" };
    j.sha256 ??= await this.hashOriginal(loc);
    if (!j.sha256) return { fail: "input_missing" };
    const chunks = Math.max(1, Math.ceil(loc.bytes / CHUNK_BYTES));
    try {
      for (let sent = 0; j.inputDone < chunks && sent < INPUT_CHUNKS_PER_ALARM; sent++) {
        const n = j.inputDone;
        const length = Math.min(CHUNK_BYTES, loc.bytes - n * CHUNK_BYTES);
        const obj = await bucket.get(loc.originalKey, { range: { offset: n * CHUNK_BYTES, length } });
        if (!obj) return { fail: "input_missing" };
        const res = await this.courier.call("PUT", `/job/input/${n}`, {
          body: obj.body.pipeThrough(this.d.lengthStream(length)),
          headers: { "content-length": String(length) },
          timeoutMs: FILE_CALL_MS * 2,
        });
        await this.courier.drain(res);
        if (!res.ok) return { fail: refusalStatus(res.status) };
        j.inputDone = n + 1;
        await writeJob(this.d.store, j);
        if (!(await this.mine(j))) return { abandon: true };
      }
      if (j.inputDone < chunks) return { phase: "input" };
      const body: StartBody = { jobId: this.jobId(j), ext: loc.ext, size: loc.bytes, sha256: j.sha256, chunks };
      const res = await this.courier.call("POST", "/job/start", {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
      });
      await this.courier.drain(res);
      if (res.status >= 500) return this.neverStarted(j);
      return res.status === 202 ? { phase: "run" } : { fail: refusalStatus(res.status) };
    } catch (e) {
      if (e instanceof ContainerFault) return { fail: e.code };
      throw e;
    }
  }

  /** A 25 s window of polling the job: stage changes go to D1, page counts only to the watcher, once a second. */
  private async run(j: JobRecord): Promise<Next> {
    if (!this.d.port.running()) return { fail: "interrupted" };
    const stop = this.d.now() + POLL_WINDOW_MS;
    try {
      for (;;) {
        const parsed = statusSchema.safeParse(await this.courier.getJson("/job/status"));
        if (!parsed.success) return { fail: "interrupted" };
        const st = parsed.data;
        if (st.state === "failed") return { fail: mapContainerError(st.error) };
        if (st.state === "idle") return { fail: "interrupted" };
        const stageChanged = st.stage !== null && st.stage !== j.lastStage;
        if (stageChanged && st.stage) {
          if (!(await setStage(this.d.db, this.key(j), st.stage, this.d.now()))) return { cancelled: true };
          j.lastStage = st.stage;
        }
        const done = Math.max(j.lastDone, st.pages?.done ?? 0);
        if ((stageChanged || done > j.lastDone) && this.d.now() - j.lastPushAt >= 1000) {
          j.lastDone = done;
          j.lastPushAt = this.d.now();
          await this.d.notify.progress(
            j.target,
            j.fileId,
            j.version,
            j.lastStage ?? "convert",
            st.pages ? done : null,
            st.pages?.total ?? null,
          );
        }
        j.lastPct = Math.max(j.lastPct, st.pct);
        await this.beat(j);
        if (st.state === "done") return { phase: "store" };
        // A video's 720p is listed ready while its full encode still runs: store and publish it now.
        if (j.preview === "none" && st.ready.includes("m/720.mp4")) {
          j.preview = "storing";
          return { phase: "store" };
        }
        if (this.d.now() >= stop) return { phase: "run" };
        await this.d.sleep(1000);
      }
    } catch (e) {
      if (e instanceof ContainerFault) return { fail: e.code };
      throw e;
    }
  }

  private async beat(j: JobRecord): Promise<void> {
    if (this.d.now() - j.lastHeartbeat < HEARTBEAT_EVERY_MS) return;
    j.lastHeartbeat = this.d.now();
    await heartbeat(this.d.db, this.key(j), this.d.now());
  }

  /** One store unit per alarm; the file and its owner are re-checked before each. */
  private async store(j: JobRecord): Promise<Next> {
    const loc = await this.located(j);
    if (!loc) return { cancelled: true };
    const env: StoreEnv = {
      courier: this.courier,
      manifest: j.preview === "storing" ? "preview.json" : "manifest.json",
      bucket: this.d.bucket(loc.bucket),
      loc,
      profile: PROFILES[j.profile],
      jobId: this.jobId(j),
      lengthStream: this.d.lengthStream,
      persist: (rec) => writeJob(this.d.store, rec),
      mine: (rec) => this.mine(rec),
    };
    const early = j.preview === "storing";
    try {
      if (!j.plan) {
        const refused = await prepare(env, j);
        if (refused && early) return await this.dropPreview(j);
        return refused ?? { phase: "store" };
      }
      const step = nextUnit(j.plan, env.profile.widths, j.unit);
      if (!step) return { phase: "publish" };
      if ((await putUnit(env, j, step.unit)) === "abandon") return { abandon: true };
      j.unit = step.index + 1;
      return { phase: nextUnit(j.plan, env.profile.widths, j.unit) ? "store" : "publish" };
    } catch (e) {
      if (e instanceof ContainerFault) return early ? await this.dropPreview(j) : { fail: e.code };
      throw e;
    }
  }

  /** The 720p could not be read or did not check out: forget it and wait for the finished job's own outputs. */
  private async dropPreview(j: JobRecord): Promise<Next> {
    this.d.log(JSON.stringify({ evt: "convert_preview_dropped" }));
    await this.deleteWritten(j);
    j.plan = null;
    j.unit = 0;
    j.preview = "dropped";
    return { phase: "run" };
  }

  private async publish(j: JobRecord): Promise<Next> {
    const plan = j.plan as Plan;
    const loc = await this.located(j);
    if (!loc) return { cancelled: true };
    const kind = kindOf(loc.ext);
    if (!decideGroups(kind, new Set(plan.passed)).ok) return { fail: "output_invalid" };
    const has = (g: Group) => plan.passed.includes(g);
    const outputs: Outputs = {
      v: 1,
      groups: { slides: has("slides"), pdf: has("pdf"), notes: has("notes"), media: has("media"), image: has("image") },
      total: plan.total,
      rendered: plan.rendered,
      files: j.stored,
      packs: Object.fromEntries(
        j.stored
          .filter((s) => s.path.endsWith(".pack"))
          .map((s) => [s.path.slice("s/".length, -".pack".length), { size: s.size }]),
      ),
      ...(!loc.sha256 && j.sha256 ? { originalSha256: j.sha256 } : {}),
    };
    // The early 720p publish keeps the row live (a stage) for the full encode; a 720p that is the last output does not.
    const early = j.preview === "storing";
    const as = early
      ? { status: "ready720" as const, stage: j.lastStage ?? "video" }
      : plan.preview
        ? { status: "ready720" as const, stage: null }
        : undefined;
    const published = await publishDone(
      this.d.db,
      this.key(j),
      {
        pages: isDocument(kind) ? plan.rendered : null,
        hasNotes: has("notes") && plan.noteCount > 0,
        hasMotion: plan.motion,
        fontsMissing: plan.fonts,
        info: plan.info ?? null,
        outputs,
        bytes: j.stored.reduce((n, s) => n + s.size, 0),
      },
      this.d.now(),
      as,
    );
    let earlyDone = published && early;
    if (!published && early) {
      // A publish that committed before its caller saw it answers false on the retry.
      const seen = await readRun(this.d.db, j.fileId, j.version, j.ownerKind as OwnerKind);
      earlyDone = seen?.status === "ready720" && seen.run_id === j.runId;
    }
    if (earlyDone) {
      j.preview = "stored";
      j.plan = null;
      j.unit = 0;
      await writeJob(this.d.store, j);
      await this.d.notify.terminal(j.target, j.fileId, j.version, "done", null);
      return { phase: "run" };
    }
    if (published) {
      await deleteRetiredPreview(this.d.bucket(loc.bucket), loc.prefix, j);
      await writeJob(this.d.store, j);
      return { done: true };
    }
    // A publish that committed before its caller saw it answers false on the retry: that is done, not cancelled.
    const row = await readRun(this.d.db, j.fileId, j.version, j.ownerKind as OwnerKind);
    const committed = row?.status === "done" || (plan.preview && row?.status === "ready720" && row.stage === null);
    return committed && row?.run_id === j.runId ? { done: true } : { cancelled: true };
  }
}
