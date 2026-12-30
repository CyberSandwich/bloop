// The one Directory object (ADR 0002): typed code to screen routing, and exact miss counts, per account for a member
// and per network hash for anyone else.
// Single-threaded, so a count and the refusal that follows it cannot race.
import { DurableObject } from "cloudflare:workers";
import { MINUTE_MS } from "../../../public/js/shared/units.js";
import type { LastRun } from "../cron.ts";
import type { Env } from "../env.ts";
import type { ClaimWho, CodeDirectory, DemoCap, Lookup } from "../seams/pairing.ts";
import type { DemoSlots } from "./demo-slots.ts";
import {
  isBlocked,
  lookupVerdict,
  MISS_WINDOW_MS,
  type MissRow,
  recordGlobalMiss,
  recordMiss,
} from "./directory-rules.ts";
import { initDirectoryStorage, ROWS_LEFT } from "./directory-schema.ts";

/**
 * An expired code keeps routing to its screen for this long, so the Screen answers `code_expired`
 * (not `code_unknown`, which would count as a guess against the phone's network).
 */
const GRAVE_MS = 5 * MINUTE_MS;
const SWEEP_MS = 80_000;
/** The global miss counter shares the `miss` table; an IP hash is hex, so this key cannot collide with one. */
const GLOBAL_KEY = "global";
const GUARD_KEY = "restore_guard_started";
const RUNS_KEY = "last_runs";

export class Directory extends DurableObject<Env> implements CodeDirectory, DemoCap {
  private readonly slots: DemoSlots;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.slots = initDirectoryStorage(ctx.storage.sql, ctx.storage.kv);
  }

  async put(code: string, screenRef: string, expiresAt: number, demo: boolean): Promise<"ok" | "collision"> {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    sql.exec("DELETE FROM code WHERE expires_at <= ?", now - GRAVE_MS);
    const held = sql
      .exec<{ screen_ref: string; expires_at: number }>("SELECT screen_ref, expires_at FROM code WHERE code = ?", code)
      .toArray()[0];
    if (held && held.screen_ref !== screenRef && held.expires_at > now) return "collision";
    sql.exec(
      "INSERT OR REPLACE INTO code (code, screen_ref, expires_at, demo) VALUES (?, ?, ?, ?)",
      code,
      screenRef,
      expiresAt,
      demo ? 1 : 0,
    );
    await this.armSweep();
    return "ok";
  }

  async lookup(code: string, netHash: string, now: number, who: ClaimWho): Promise<Lookup> {
    const sql = this.ctx.storage.sql;
    // A member's misses are their own, so one phone's typing never stops the others behind the same address. A network
    // hash is hex, so this prefix cannot collide with one.
    const guesser = who.account ? `account:${who.account}` : netHash;
    const misses = this.missRow(guesser);
    // A signed-out owner has an account to count on instead. Answered before the code is read, so it says nothing of it.
    if (isBlocked(misses, now))
      return { ok: false, error: who.kind === "owner" && !who.signedIn ? "auth_required" : "rate_limited" };

    const hit = sql
      .exec<{ screen_ref: string; demo: number }>("SELECT screen_ref, demo FROM code WHERE code = ?", code)
      .toArray()[0];
    const verdict = lookupVerdict(hit ? { screenRef: hit.screen_ref, demo: hit.demo === 1 } : null, who);
    if (verdict.ok) return verdict;
    if (!verdict.miss) return { ok: false, error: verdict.error };

    this.saveMiss(guesser, recordMiss(misses, now));
    const global = recordGlobalMiss(this.missRow(GLOBAL_KEY), now);
    this.saveMiss(GLOBAL_KEY, global.row);
    if (global.alarm) console.warn(JSON.stringify({ evt: "pair.miss_alarm", misses: global.row.count }));
    await this.armSweep();
    return { ok: false, error: verdict.error };
  }

  async demoReserve(screenRef: string, netHash: string, holdMs: number, cap: number, perIp: number): Promise<boolean> {
    return this.slots.reserve(screenRef, netHash, Date.now(), holdMs, cap, perIp);
  }

  async demoRelease(screenRef: string): Promise<void> {
    this.slots.release(screenRef);
  }

  async remove(code: string): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM code WHERE code = ?", code);
  }

  /** The health check's question: this object runs and its storage answers. Reads one row at most, writes nothing. */
  async alive(): Promise<void> {
    this.ctx.storage.sql.exec("SELECT 1 FROM code LIMIT 1").toArray();
  }

  /** Notes how a job or a mail went (cron.ts, auth/email.ts): kept here since a database restore cannot undo it. */
  async noteRun(name: string, ok: boolean): Promise<void> {
    const now = Date.now();
    const all = this.lastRuns();
    all[name] = ok ? { ok: now, failed: null } : { ok: all[name]?.ok ?? now, failed: now };
    this.ctx.storage.kv.put(RUNS_KEY, all);
  }

  /** The last run of each name, for the health answer. A name never seen counts from now, so a new job that never runs is late too. */
  async runs(names: readonly string[]): Promise<Record<string, LastRun>> {
    const all = this.lastRuns();
    const fresh = names.filter((name) => !all[name]);
    for (const name of fresh) all[name] = { ok: Date.now(), failed: null };
    if (fresh.length > 0) this.ctx.storage.kv.put(RUNS_KEY, all);
    return all;
  }

  /** Whether the restore guard ever ran (library/restore-guard.ts): kept here since a database restore cannot undo it. */
  async guardStarted(): Promise<boolean> {
    return this.ctx.storage.kv.get<boolean>(GUARD_KEY) === true;
  }

  async startGuard(): Promise<void> {
    if (!(await this.guardStarted())) this.ctx.storage.kv.put(GUARD_KEY, true);
  }

  override async alarm(): Promise<void> {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    sql.exec("DELETE FROM code WHERE expires_at <= ?", now - GRAVE_MS);
    sql.exec("DELETE FROM miss WHERE window_start <= ?", now - MISS_WINDOW_MS);
    this.slots.prune(now);
    if (sql.exec<{ n: number }>(ROWS_LEFT).one().n) await this.ctx.storage.setAlarm(now + SWEEP_MS);
  }

  private lastRuns(): Record<string, LastRun> {
    return this.ctx.storage.kv.get<Record<string, LastRun>>(RUNS_KEY) ?? {};
  }

  private missRow(key: string): MissRow | null {
    const row = this.ctx.storage.sql
      .exec<{ count: number; window_start: number }>("SELECT count, window_start FROM miss WHERE ip_hash = ?", key)
      .toArray()[0];
    return row ? { count: row.count, windowStart: row.window_start } : null;
  }

  private saveMiss(key: string, row: MissRow): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO miss (ip_hash, count, window_start) VALUES (?, ?, ?)",
      key,
      row.count,
      row.windowStart,
    );
  }

  private async armSweep(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + SWEEP_MS);
  }
}
