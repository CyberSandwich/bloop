// GuestDrop over an R2 bucket (private, `eu`) and the D1 `guest_file` ledger (ADR 0005). Objects live at
// `g/<128-bit random>`: the key is the capability, and it is only ever handed to /f/ through the session.
import type { FileType } from "../../../shared/protocol.ts";
import type { Db } from "../../auth/db.ts";
import { newRef, toHex } from "../../ids.ts";
import type { ByteRange } from "../open-path/range.ts";
import { dropError } from "./formats.ts";
import {
  type Accepted,
  type GuestDrop,
  QuotaExhausted,
  type RangeReader,
  type Reservation,
  type Upload,
} from "./index.ts";
import { DEFAULT_OP_CAPS, type OpCaps, R2Meter } from "./meter.ts";
import { type Verdict, validate } from "./validate.ts";

/** The slice of an R2 bucket this file uses; the platform binding satisfies it (see `bucketOf`). */
export interface Bucket {
  put(
    key: string,
    value: ReadableStream<Uint8Array>,
    options?: { customMetadata?: Record<string, string> },
  ): Promise<{ size: number }>;
  get(
    key: string,
    options?: { range?: { offset: number; length: number } },
  ): Promise<{ body: ReadableStream<Uint8Array>; size: number; arrayBuffer(): Promise<ArrayBuffer> } | null>;
  head(key: string): Promise<{ size: number } | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: {
    prefix?: string;
    cursor?: string;
  }): Promise<{ objects: { key: string; uploaded: Date }[]; truncated: boolean; cursor?: string }>;
}

/** The one cast from the platform binding to the slice above. */
export const bucketOf = (binding: unknown): Bucket => binding as Bucket;

// Declared here because the Node tsconfig (tests) has no Workers types; undefined outside the Workers runtime.
declare const FixedLengthStream: (new (length: number) => TransformStream<Uint8Array, Uint8Array>) | undefined;
declare const crypto: Crypto & {
  DigestStream?: new (algorithm: string) => WritableStream<Uint8Array> & { digest: Promise<ArrayBuffer> };
};

const PREFIX = "g/";
const MAX_SWEEP_PAGES = 20;

/** The live guest bytes of both ledgers, `guest_file` and `guest_item`: the one number every budget compares (D9). */
export const LIVE_GUEST_BYTES = `((SELECT COALESCE(SUM(bytes), 0) FROM guest_file WHERE deleted_at IS NULL)
  + (SELECT COALESCE(SUM(bytes), 0) FROM guest_item WHERE deleted_at IS NULL))`;

export class R2GuestDrop implements GuestDrop {
  constructor(
    private readonly bucket: Bucket,
    private readonly db: Db,
    private readonly budgetBytes: number,
    private readonly now: () => number = Date.now,
    caps: OpCaps = DEFAULT_OP_CAPS,
  ) {
    this.meter = new R2Meter(db, caps, now);
  }

  private readonly meter: R2Meter;

  /** Counts one billed operation before it runs (meter.ts); refuses it at the cap, and when the count cannot be written. */
  private async metered<T>(cls: "A" | "B", op: () => Promise<T>): Promise<T> {
    if (!(await this.meter.charge(cls))) throw new QuotaExhausted();
    return op();
  }

  async reserve(sessionId: string, bytes: number, name: string, type: FileType): Promise<Reservation> {
    if (!(await this.meter.hasRoom())) return { ok: false, error: "storage_full" };
    const r2Key = `${PREFIX}${newRef()}`;
    // One statement, so concurrent drops cannot both pass the budget check. Only a closed row is replaced: a live
    // row may own an object, and overwriting it would leave that object untracked by the budget.
    const res = await this.db
      .prepare(
        `INSERT INTO guest_file (session_id, r2_key, bytes, type, sha256, name, created_at, deleted_at)
         SELECT ?1, ?2, ?3, ?4, '', ?5, ?6, NULL
         WHERE ${LIVE_GUEST_BYTES} + ?3 <= ?7
         ON CONFLICT (session_id) DO UPDATE SET r2_key = excluded.r2_key, bytes = excluded.bytes, type = excluded.type,
           sha256 = excluded.sha256, name = excluded.name, created_at = excluded.created_at, deleted_at = NULL
           WHERE guest_file.deleted_at IS NOT NULL`,
      )
      .bind(sessionId, r2Key, bytes, type, name, this.now(), this.budgetBytes)
      .run();
    if (res.meta.changes > 0) return { ok: true, r2Key };
    const live = await this.db
      .prepare("SELECT 1 AS one FROM guest_file WHERE session_id = ? AND deleted_at IS NULL")
      .bind(sessionId)
      .first();
    return { ok: false, error: live ? "already_uploaded" : "storage_full" };
  }

  async accept(u: Upload, maxBytes: number): Promise<Accepted> {
    if (u.length > maxBytes) return { ok: false, error: "too_large" };
    let stored: { size: number; sha256: string } | null;
    let checked: Verdict<FileType> | null = null;
    try {
      stored = await this.store(u);
      if (stored) checked = await validate(this.ranges(u.r2Key, stored.size), u.declaredType);
    } catch (e) {
      if (!(e instanceof QuotaExhausted)) throw e;
      await this.delete(u.r2Key);
      return { ok: false, error: "storage_full" };
    }
    if (!stored || !checked) {
      await this.delete(u.r2Key);
      return { ok: false, error: "upload_aborted" };
    }
    if (!checked.ok) {
      await this.delete(u.r2Key);
      return { ok: false, error: dropError(checked.error) };
    }
    await this.db
      .prepare("UPDATE guest_file SET bytes = ?, sha256 = ? WHERE session_id = ? AND r2_key = ?")
      .bind(stored.size, stored.sha256, u.sessionKey, u.r2Key)
      .run();
    return {
      ok: true,
      file: { r2Key: u.r2Key, name: u.name, type: checked.type, bytes: stored.size, sha256: stored.sha256 },
    };
  }

  /**
   * Streams the body into the bucket through a fixed-length stream (the declared length is the cap: a longer or
   * shorter body errors) and a digest. Null when the body did not match or the bucket refused it.
   */
  private async store(u: Upload): Promise<{ size: number; sha256: string } | null> {
    if (typeof FixedLengthStream === "undefined" || !crypto.DigestStream) throw new Error("needs the Workers runtime");
    if (!(await this.meter.charge("A"))) throw new QuotaExhausted();
    const fixed = new FixedLengthStream(u.length);
    const digest = new crypto.DigestStream("SHA-256");
    const hasher = digest.getWriter();
    const tap = new TransformStream<Uint8Array, Uint8Array>({
      async transform(chunk, controller) {
        await hasher.write(chunk);
        controller.enqueue(chunk);
      },
      flush: () => hasher.close(),
    });
    const piped = u.body.pipeThrough(tap).pipeTo(fixed.writable);
    const put = this.bucket.put(u.r2Key, fixed.readable, { customMetadata: { session: u.sessionKey } });
    const [pipe, object] = await Promise.allSettled([piped, put]);
    if (pipe.status === "rejected" || object.status === "rejected") return null;
    return { size: object.value.size, sha256: toHex(await digest.digest) };
  }

  private ranges(key: string, size: number): RangeReader {
    return {
      size,
      read: async (offset, length) => {
        if (length <= 0 || offset >= size) return new Uint8Array();
        const part = await this.metered("B", () => this.bucket.get(key, { range: { offset, length } }));
        return part ? new Uint8Array(await part.arrayBuffer()) : new Uint8Array();
      },
    };
  }

  async read(r2Key: string, range?: ByteRange) {
    const object = await this.metered("B", () => this.bucket.get(r2Key, range ? { range } : undefined));
    return object ? { body: object.body, size: object.size } : null;
  }

  async delete(r2Key: string): Promise<void> {
    await this.bucket.delete(r2Key);
  }

  /** Some of a session's `guest_item` ids, or all of them with none named: the rows still live. */
  private liveItems(sessionId: string, items?: readonly string[]): Promise<{ id: string; r2_key: string }[]> {
    return this.db
      .prepare(
        `SELECT id, r2_key FROM guest_item WHERE session_id = ?1 AND deleted_at IS NULL
           AND (?2 IS NULL OR id IN (SELECT value FROM json_each(?2)))`,
      )
      .bind(sessionId, items ? JSON.stringify(items) : null)
      .all<{ id: string; r2_key: string }>()
      .then((r) => r.results);
  }

  async itemIds(sessionId: string, items?: readonly string[]): Promise<string[]> {
    return (await this.liveItems(sessionId, items)).map((r) => r.id);
  }

  async purge(sessionId: string | null, r2Key: string | null, items?: readonly string[]): Promise<boolean> {
    // `items` names the files of one decision (Cancel, an unticked row); the single-file ledger belongs to the session.
    const row =
      sessionId && !items
        ? await this.db
            .prepare("SELECT r2_key FROM guest_file WHERE session_id = ? AND deleted_at IS NULL")
            .bind(sessionId)
            .first<{ r2_key: string }>()
        : null;
    const added = sessionId ? await this.liveItems(sessionId, items) : [];
    const keys = [...new Set([r2Key, row?.r2_key, ...added.map((r) => r.r2_key)].filter((k): k is string => !!k))];
    // The existence check only feeds the audit: past the cap, or when the count fails, the (free) delete still runs.
    const heads = await Promise.all(
      keys.map(async (k) => (await this.meter.charge("B").catch(() => false)) && (await this.bucket.head(k)) !== null),
    );
    const found = heads.some(Boolean);
    // One DeleteObject each: only that call is documented as free, the bulk DeleteObjects is not.
    for (const k of keys) {
      await this.bucket.delete(k);
      await this.deleteConverted(k);
    }
    // Marked only after the delete returned: a failed delete leaves the row for the sweep (DROP-07).
    if (sessionId && !items) {
      await this.db
        .prepare("UPDATE guest_file SET deleted_at = ? WHERE session_id = ? AND deleted_at IS NULL")
        .bind(this.now(), sessionId)
        .run();
    }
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
    return found || row !== null || added.length > 0;
  }

  /** The converter's outputs sit under `<key>/` (d/, n/); a list past the op cap leaves them to the lifecycle rule. */
  private async deleteConverted(key: string): Promise<void> {
    let cursor: string | undefined;
    for (let page = 0; page < MAX_SWEEP_PAGES; page++) {
      if (!(await this.meter.charge("A").catch(() => false))) return;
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
      if (!(await this.meter.charge("A"))) return deleted;
      const listed = await this.bucket.list({ prefix: PREFIX, ...(cursor ? { cursor } : {}) });
      const old = listed.objects.filter((o) => o.uploaded.getTime() < cutoff).map((o) => o.key);
      if (old.length > 0) {
        // The bulk delete is not documented as free, so it is counted as one class A operation.
        if (!(await this.meter.charge("A"))) return deleted;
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
    if (listedAll) await this.closeRows("deleted_at IS NULL AND created_at < ?2", cutoff);
    return deleted;
  }

  /** The sweep's one close of both ledgers: `where` binds the time as ?1 and its own value as ?2. */
  private async closeRows(where: string, bound: string | number): Promise<void> {
    for (const table of ["guest_file", "guest_item"]) {
      await this.db.prepare(`UPDATE ${table} SET deleted_at = ?1 WHERE ${where}`).bind(this.now(), bound).run();
    }
  }
}
