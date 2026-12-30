// One per user (idFromName(userId), eu): conversion progress, the user's live screens
// and the export lease (ADR 0015, 0016). It holds only ephemeral rows; the library itself is D1's.
// It never sets a timer and never leaves a promise un-awaited, so it hibernates between calls (LIB-11 hibernate).
import { DurableObject } from "cloudflare:workers";
import { HOUR_MS } from "../../../public/js/shared/units.js";
import { dbOf } from "../auth/db.ts";
import { convertedOf, readRun } from "../convert/results.ts";
import type { Env } from "../env.ts";
import { purgeDueFiles } from "../library/purge.ts";
import { purgeDepsFor } from "../library/wiring.ts";
import { screenStub } from "../stubs.ts";
import {
  allProgress,
  clearProgress,
  dropScreens,
  EXPORT_LEASE,
  EXPORT_LEASE_MS,
  endScreenRow,
  endScreenRows,
  idemGet,
  idemPut,
  leaseHeld,
  liveScreens,
  type Progress,
  prune,
  putScreen,
  recordProgress,
  releaseLease,
  renewLease,
  rowsLeft,
  type ScreenFilter,
  type ScreenRow,
  screensMatching,
  takeLease,
} from "./user-library-rules.ts";
import { initUserLibraryStorage } from "./user-library-schema.ts";

const SWEEP_MS = HOUR_MS;
/** While due files remain, the next purge round runs this soon. */
const PURGE_ROUND_MS = 30_000;
const PURGE_ROUNDS_PER_ALARM = 5;
const USER_KEY = "uid";

export class UserLibrary extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const repaired = initUserLibraryStorage(ctx.storage.sql, ctx.storage.kv);
    if (repaired.length > 0)
      console.warn(
        JSON.stringify({
          evt: "user_library_schema_repaired",
          tables: repaired,
        }),
      );
  }

  // ---- Conversion (V) ------------------------------------------------------------------------

  async progress(id: string, version: number, stage: string, done: number, total: number): Promise<void> {
    recordProgress(this.ctx.storage.sql, { id, version, stage, done, total }, Date.now());
    await this.arm();
  }

  /** What the tree answers for a file still preparing. */
  async currentProgress(): Promise<Progress[]> {
    return allProgress(this.ctx.storage.sql);
  }

  async derivedReady(id: string, version: number): Promise<void> {
    clearProgress(this.ctx.storage.sql, id, version);
    await this.tellScreens(id, version);
  }

  /**
   * A session approved before its file finished converting learns the flags now (flow: Present from the library). The
   * Screen ignores a ref it does not hold or a session that ended, so a late or repeated call changes nothing; a
   * screen that cannot be reached asks again when its viewer reloads, so a failure is only logged.
   */
  private async tellScreens(id: string, version: number): Promise<void> {
    const rows = liveScreens(this.ctx.storage.sql).filter((r) => r.fileIds.includes(id));
    if (rows.length === 0) return;
    const row = await readRun(dbOf(this.env.DB), id, version, "library");
    const done = row ? convertedOf(row) : null;
    if (!done) return;
    const ref = `${id}:${version}`;
    for (const r of rows) {
      await screenStub(this.env, r.screenRef)
        .derivedReady(ref, done.derived, done.extra)
        .catch(() => console.error(JSON.stringify({ evt: "derived_ready_failed" })));
    }
  }

  async derivedFailed(id: string, version: number): Promise<void> {
    clearProgress(this.ctx.storage.sql, id, version);
  }

  // ---- Live screens (P1) ---------------------------------------------------------------------

  async screenStarted(row: ScreenRow): Promise<void> {
    putScreen(this.ctx.storage.sql, row);
  }

  async screenEnded(sessionId: string): Promise<void> {
    endScreenRow(this.ctx.storage.sql, sessionId, Date.now());
  }

  async listScreens(): Promise<ScreenRow[]> {
    return liveScreens(this.ctx.storage.sql);
  }

  /**
   * Ends the user's live screens, all of them or those of one phone session or showing one file. Each Screen ends its own
   * session, and only if the pairing's user is `userId`; a row is marked ended only once its Screen confirmed, so a
   * Screen that could not be reached stays listed. Returns how many were ended.
   */
  async endScreens(userId: string, filter: ScreenFilter = {}): Promise<number> {
    const rows = screensMatching(liveScreens(this.ctx.storage.sql), filter);
    return endScreenRows(
      this.ctx.storage.sql,
      rows,
      async (row) => {
        const ended = await screenStub(this.env, row.screenRef).endFromOwner(userId, row.sessionId);
        if (!ended.ok) console.error(JSON.stringify({ evt: "end_screen_failed", error: ended.error }));
        return ended.ok;
      },
      Date.now(),
    );
  }

  async forgetScreens(sessionIds: string[]): Promise<void> {
    dropScreens(this.ctx.storage.sql, sessionIds);
  }

  // ---- Erasure -------------------------------------------------------------------------------

  /** Account purge: the storage and its alarm go. */
  async purge(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    // The instance keeps running after this call: a stream that is still ending calls exportEnd, which needs its tables.
    initUserLibraryStorage(this.ctx.storage.sql, this.ctx.storage.kv);
  }

  // ---- Idempotency (the adapter behind idem.ts) ----------------------------------------------

  async idemGet(key: string) {
    return idemGet(this.ctx.storage.sql, key, Date.now());
  }

  async idemPut(key: string, bodyHash: string, answer: string): Promise<void> {
    idemPut(this.ctx.storage.sql, key, bodyHash, answer, Date.now());
    await this.arm();
  }

  /**
   * True when `holder` holds `name` for `ttlMs` from now: one holder at a time, until `release`, or `ttlMs` after its
   * last call if it died. The holder calls again to keep it.
   */
  async claim(name: string, holder: string, ttlMs: number): Promise<boolean> {
    const sql = this.ctx.storage.sql;
    return renewLease(sql, name, holder, Date.now(), ttlMs) || takeLease(sql, name, holder, Date.now(), ttlMs);
  }

  async release(name: string, holder: string): Promise<void> {
    releaseLease(this.ctx.storage.sql, name, holder);
  }

  // ---- Export lease and purge ----------------------------------------------------------------

  /** One export at a time: true when `holder` took the lease (15 minutes, renewed while the client reads). */
  async exportBegin(holder: string): Promise<boolean> {
    const taken = takeLease(this.ctx.storage.sql, EXPORT_LEASE, holder, Date.now(), EXPORT_LEASE_MS);
    await this.arm();
    return taken;
  }

  /** The download is still moving bytes: the lease runs on. False when it already lapsed. */
  async exportBeat(holder: string): Promise<boolean> {
    return renewLease(this.ctx.storage.sql, EXPORT_LEASE, holder, Date.now(), EXPORT_LEASE_MS);
  }

  async exportEnd(holder: string): Promise<void> {
    releaseLease(this.ctx.storage.sql, EXPORT_LEASE, holder);
  }

  async exportActive(): Promise<boolean> {
    return leaseHeld(this.ctx.storage.sql, EXPORT_LEASE, Date.now());
  }

  /** Delete Now or Empty Trash made files due: purge them now, and keep going in rounds while more are due. */
  async kickPurge(userId: string): Promise<void> {
    this.ctx.storage.kv.put(USER_KEY, userId);
    await this.ctx.storage.setAlarm(Date.now());
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    prune(this.ctx.storage.sql, now);
    const { more, pass2 } = await this.purgeRound();
    await this.ctx.storage.deleteAlarm();
    await this.arm(more ? [Date.now() + PURGE_ROUND_MS] : pass2 === null ? [] : [pass2]);
  }

  /** The user's due files, a few R2 rounds at a time: whether more are due now, and when the next second pass is. */
  private async purgeRound(): Promise<{ more: boolean; pass2: number | null }> {
    const userId = this.ctx.storage.kv.get<string>(USER_KEY);
    if (!userId) return { more: false, pass2: null };
    const sql = this.ctx.storage.sql;
    const deps = {
      ...purgeDepsFor(this.env),
      exporting: async () => leaseHeld(sql, EXPORT_LEASE, Date.now()),
    };
    const report = await purgeDueFiles(this.env, { userId, budget: { rounds: PURGE_ROUNDS_PER_ALARM } }, deps);
    return { more: report.more, pass2: report.nextPass2 };
  }

  /** One alarm at the next need, or none: the next sweep while ephemeral rows are left, `extra`. */
  private async arm(extra: number[] = []): Promise<void> {
    const now = Date.now();
    const times = [...extra];
    if (rowsLeft(this.ctx.storage.sql)) times.push(now + SWEEP_MS);
    const current = await this.ctx.storage.getAlarm();
    if (times.length === 0) {
      if (current !== null) await this.ctx.storage.deleteAlarm();
      return;
    }
    const next = Math.max(Math.min(...times), now + 1000);
    if (current === null || current > next) await this.ctx.storage.setAlarm(next);
  }
}
