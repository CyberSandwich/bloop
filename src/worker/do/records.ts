// The audit and metric records of the Screen object that D1 does not hold yet. A record is stored in the same
// synchronous step as the change it tells of, and leaves only once D1 took it, so nobody waits for D1 and neither a
// failed write, a sleep nor a restart loses one. No Cloudflare types, so unit tests drive it with a Map.
import { HOUR_MS } from "../../../public/js/shared/units.js";
import type { AuditEvent } from "../audit.ts";
import type { MetricEvent } from "../metrics.ts";
import type { Kv } from "./ledger.ts";

export type Kept = { audit: AuditEvent } | { metric: MetricEvent };

export interface RecordKv extends Kv {
  delete(key: string): unknown;
  list<T>(options: { prefix: string; reverse?: boolean; limit?: number }): Iterable<[string, T]>;
}

/** One key per record, numbered in order: a new key needs no numbered step in schema.ts, since no older form exists. */
const PREFIX = "record:";
const keyOf = (n: number): string => PREFIX + String(n).padStart(9, "0");
export const isRecordKey = (key: string): boolean => key.startsWith(PREFIX);

const FIRST_RETRY_MS = 10_000;

/** D1 refused the record itself (any constraint, a value or size it cannot hold), so a repeat fails too; all else is an outage. */
const NEVER = /constraint failed|SQLITE_(CONSTRAINT|MISMATCH|TOOBIG)|D1_TYPE_ERROR/;
const isRefused = (error: unknown): boolean => error instanceof Error && NEVER.test(error.message);

export class Records {
  private writing = false;
  private done: Promise<void> = Promise.resolve();
  private retryAt: number | null = null;
  /** Kept by this instance and not tried yet: only these cannot be in D1 already. */
  private readonly untried = new Set<string>();

  constructor(
    private readonly kv: RecordKv,
    /** `again`: an earlier try may have reached D1 without its answer reaching here. */
    private readonly write: (record: Kept, again: boolean) => Promise<void>,
  ) {}

  private end(reverse: boolean): [string, Kept] | undefined {
    return [...this.kv.list<Kept>({ prefix: PREFIX, reverse, limit: 1 })][0];
  }

  /** Stores `record`; call in the same synchronous step as the change. False while a `flush` runs, which takes it too. */
  add(record: Kept): boolean {
    const last = this.end(true)?.[0];
    const key = keyOf(last === undefined ? 0 : Number(last.slice(PREFIX.length)) + 1);
    this.kv.put(key, record);
    this.untried.add(key);
    return !this.writing;
  }

  /** When the alarm must try again, null with nothing kept. The wait grows with the oldest record's age, to an hour. */
  dueAt(now: number): number | null {
    const oldest = this.end(false)?.[1];
    if (!oldest) return null;
    const { at } = "audit" in oldest ? oldest.audit : oldest.metric;
    this.retryAt ??= now + Math.min(HOUR_MS, Math.max(FIRST_RETRY_MS, now - at));
    return this.retryAt;
  }

  /**
   * Writes every record in order and never throws; a call while one runs waits for that one. It stops at the first failure, so a session's
   * rows keep their order; a record D1 can never take is dropped, so it does not hold back the rest.
   */
  flush(): Promise<void> {
    this.retryAt = null;
    if (!this.writing) this.done = this.drain();
    return this.done;
  }

  private async drain(): Promise<void> {
    this.writing = true;
    try {
      for (let next = this.end(false); next; next = this.end(false)) {
        const [key, record] = next;
        const effect = "audit" in record ? "audit" : "metric";
        try {
          await this.write(record, !this.untried.delete(key));
        } catch (error) {
          // The effect alone: the error's own words can hold a file name.
          const refused = isRefused(error);
          console.error(JSON.stringify({ evt: refused ? "record_refused" : "record_failed", effect }));
          if (!refused) return;
        }
        this.kv.delete(key);
      }
    } finally {
      this.writing = false;
      this.retryAt = null;
    }
  }
}
