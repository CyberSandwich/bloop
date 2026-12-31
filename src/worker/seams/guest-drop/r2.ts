// GuestDrop over an R2 bucket (private, `eu`) and the D1 `guest_item` ledger (ADR 0005). Objects live at
// `g/<128-bit random>`: the key is the capability, and it is only ever handed to /f/ through the session.
import type { Db } from "../../auth/db.ts";
import { MAX_COPY_ATTEMPTS } from "../../library/hold.ts";
import { pendingHold } from "../../library/purge.ts";
import type { Spend } from "../../spend/client.ts";
import type { ByteRange } from "../open-path/range.ts";
import { type GuestDrop, QuotaExhausted } from "./index.ts";

/** The slice of an R2 bucket this file uses; the platform binding satisfies it (see `bucketOf`). */
export interface Bucket {
  get(
    key: string,
    options?: { range?: { offset: number; length: number } },
  ): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
  head(key: string): Promise<{ size: number } | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: {
    prefix?: string;
    cursor?: string;
  }): Promise<{ objects: { key: string; uploaded: Date }[]; truncated: boolean; cursor?: string }>;
}

/** The one cast from the platform binding to the slice above. */
export const bucketOf = (binding: unknown): Bucket => binding as Bucket;

const PREFIX = "g/";
const MAX_SWEEP_PAGES = 20;

/** The live guest bytes: the one number the budget compares (D9). */
export const LIVE_GUEST_BYTES = "(SELECT COALESCE(SUM(bytes), 0) FROM guest_item WHERE deleted_at IS NULL)";

/**
 * Guest objects a report's copy is still owed from (OSA-02), ?1 being now: the sweep spares them while tries remain.
 * The bucket's one-day rule still ends them. Their converted copies are not needed and go as usual.
 */
const OWED_SQL = `SELECT g.r2_key FROM hold h
  JOIN guest_item g ON g.id = h.file_id
  WHERE ${pendingHold(1)} AND h.attempts < ${MAX_COPY_ATTEMPTS}`;

/**
 * Guest objects of a session whose row is open, with their converted copies: retention.ts closes the row of one that is
 * over. The bucket's one-day rule ends them all the same.
 */
const IN_USE_SQL = `SELECT g.r2_key FROM guest_item g JOIN session s ON s.id = g.session_id
  WHERE g.deleted_at IS NULL AND s.ended_at IS NULL`;

export class R2GuestDrop implements GuestDrop {
  constructor(
    private readonly bucket: Bucket,
    private readonly db: Db,
    private readonly now: () => number,
    private readonly spend: Pick<Spend, "charge">,
  ) {}

  /** Counts one billed operation on the spend guard before it runs: false at the month's cap or with no guard. */
  private async charge(cls: "A" | "B"): Promise<boolean> {
    return (await this.spend.charge(cls, 1, true)).ok;
  }

  /** A read for a screen is refused at the cap alone: a guard that cannot be reached must not stop a presentation. */
  private async metered<T>(op: () => Promise<T>): Promise<T> {
    const charged = await this.spend.charge("B", 1);
    if (!charged.ok && charged.reason === "cap_hit") throw new QuotaExhausted();
    return op();
  }

  async read(r2Key: string, range?: ByteRange) {
    const object = await this.metered(() => this.bucket.get(r2Key, range ? { range } : undefined));
    return object ? { body: object.body, size: object.size } : null;
  }

  async delete(r2Key: string): Promise<void> {
    await this.bucket.delete(r2Key);
  }

  /** Some of a session's `guest_item` ids, or all of them with none named: the rows still live. `owed`: a report's copy of it is still to be made. */
  private liveItems(sessionId: string, items?: readonly string[]) {
    return this.db
      .prepare(
        `SELECT id, r2_key, EXISTS (SELECT 1 FROM hold WHERE file_id = guest_item.id AND ${pendingHold(3)}) AS owed
         FROM guest_item WHERE session_id = ?1 AND deleted_at IS NULL
           AND (?2 IS NULL OR id IN (SELECT value FROM json_each(?2)))`,
      )
      .bind(sessionId, items ? JSON.stringify(items) : null, this.now())
      .all<{ id: string; r2_key: string; owed: number }>()
      .then((r) => r.results);
  }

  async itemIds(sessionId: string, items?: readonly string[]): Promise<string[]> {
    return (await this.liveItems(sessionId, items)).map((r) => r.id);
  }

  async purge(sessionId: string | null, r2Key: string | null, items?: readonly string[]): Promise<boolean> {
    const live = sessionId ? await this.liveItems(sessionId, items) : [];
    // A reported file whose copy is still pending stays (OSA-02): the hourly job copies it, and the sweep and the
    // bucket's one-day rule remove it later.
    const kept = new Set(live.filter((r) => r.owed).map((r) => r.r2_key));
    const added = live.filter((r) => !kept.has(r.r2_key));
    const keys = [...new Set([r2Key, ...added.map((r) => r.r2_key)])].filter((k): k is string => !!k && !kept.has(k));
    // The existence check only feeds the audit: past the cap, or when the count fails, the (free) delete still runs.
    const heads = await Promise.all(
      keys.map(async (k) => (await this.charge("B")) && (await this.bucket.head(k)) !== null),
    );
    const found = heads.some(Boolean);
    // One DeleteObject each: only that call is documented as free, the bulk DeleteObjects is not.
    for (const k of keys) {
      await this.bucket.delete(k);
      await this.deleteConverted(k);
    }
    // Marked only after the delete returned: a failed delete leaves the row for the sweep (DROP-07).
    if (added.length > 0) {
      await this.db
        .prepare(
          "UPDATE guest_item SET deleted_at = ?1 WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?2))",
        )
        .bind(this.now(), JSON.stringify(added.map((r) => r.id)))
        .run();
      // The conversion's restart context (the IP hash, the owner's account id) ends with the session; retention.ts backs it up.
      await this.db
        .prepare(
          `UPDATE derived SET guest_screen = NULL, guest_scope = NULL, guest_user = NULL
           WHERE owner_kind = 'guest' AND file_id IN (SELECT value FROM json_each(?1))`,
        )
        .bind(JSON.stringify(added.map((r) => r.id)))
        .run();
    }
    return found || added.length > 0;
  }

  /** The converter's outputs sit under `<key>/` (d/, n/); a list past the op cap leaves them to the lifecycle rule. */
  private async deleteConverted(key: string): Promise<void> {
    let cursor: string | undefined;
    for (let page = 0; page < MAX_SWEEP_PAGES; page++) {
      if (!(await this.charge("A"))) return;
      const listed = await this.bucket.list({ prefix: `${key}/`, ...(cursor ? { cursor } : {}) });
      for (const o of listed.objects) await this.bucket.delete(o.key);
      if (!listed.truncated) return;
      cursor = listed.cursor;
    }
  }

  async sweep(olderThanMs: number): Promise<number> {
    const cutoff = this.now() - olderThanMs;
    let cursor: string | undefined;
    let deleted = 0;
    let listedAll = false;
    for (let page = 0; page < MAX_SWEEP_PAGES; page++) {
      // Past the cap the sweep stops and leaves the remaining rows open: the 1-day lifecycle rule still deletes the objects.
      if (!(await this.charge("A"))) return deleted;
      const listed = await this.bucket.list({ prefix: PREFIX, ...(cursor ? { cursor } : {}) });
      const due = listed.objects.filter((o) => o.uploaded.getTime() < cutoff).map((o) => o.key);
      const [owed, inUse] =
        due.length > 0 ? await Promise.all([this.keysOf(OWED_SQL, true), this.keysOf(IN_USE_SQL)]) : [];
      // A converted copy's key goes on after its file's: `g/<random>/...`.
      const old = due.filter((key) => !owed?.has(key) && !inUse?.has(key.split("/").slice(0, 2).join("/")));
      if (old.length > 0) {
        // The bulk delete is not documented as free, so it is counted as one class A operation.
        if (!(await this.charge("A"))) return deleted;
        await this.bucket.delete(old);
        deleted += old.length;
        await this.closeRows("deleted_at IS NULL AND r2_key IN (SELECT value FROM json_each(?2))", JSON.stringify(old));
      }
      if (!listed.truncated) {
        listedAll = true;
        break;
      }
      cursor = listed.cursor;
    }
    // Only a complete listing proves the rest are gone: rows of the same age are then done too, including a
    // reservation whose upload never landed. A cut-off listing leaves them for the next run.
    // A spared row stays open too: the copy is read through it.
    if (listedAll)
      await this.closeRows(
        `deleted_at IS NULL AND created_at < ?2 AND r2_key NOT IN (${OWED_SQL}) AND r2_key NOT IN (${IN_USE_SQL})`,
        cutoff,
      );
    return deleted;
  }

  /** `timed`: the statement binds the time as ?1. */
  private async keysOf(sql: string, timed = false): Promise<Set<string>> {
    const { results } = await this.db
      .prepare(sql)
      .bind(...(timed ? [this.now()] : []))
      .all<{ r2_key: string }>();
    return new Set(results.map((r) => r.r2_key));
  }

  /** `where` binds the time as ?1 and its own value as ?2. */
  private async closeRows(where: string, bound: string | number): Promise<void> {
    await this.db.prepare(`UPDATE guest_item SET deleted_at = ?1 WHERE ${where}`).bind(this.now(), bound).run();
  }
}
