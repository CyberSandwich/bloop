// The NCA hold (OSA-02, LIB-11): a reported file is copied to the library bucket under `h/<holdId>`, outside the user's
// prefix and every purge. The `hold` row is written once the source is known to exist and is pending (`copied_at` NULL)
// until the copy is made, so a copy is never untracked and the purge claim refuses a file whose copy is pending. Never
// the guest bucket: its one-day expiry is bucket-wide.

import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../../public/js/shared/units.js";
import { newRef } from "../ids.ts";
import { bucketOf, type LibraryBucket } from "./bucket.ts";
import { libDbOf } from "./store.ts";

const YEAR_MS = 365 * DAY_MS;
/** One call copies at most this many; the caller loops while `more`. */
const HOLD_BATCH = 10;
const RELEASE_BATCH = 50;

export type HoldTarget =
  | { fileIds: readonly string[] }
  /** Every file the user created in [from, to]: the window form of regulation 8(2). */
  | { userId: string; from: number; to: number };

interface Source {
  fileId: string;
  ownerId: string | null;
  bucket: "library" | "guest";
  key: string;
  sha256: string | null;
}

export const holdKey = (holdId: string): string => `h/${holdId}`;

/** `absent` are named ids with no readable source: a purged or unknown file. */
async function sourcesOf(
  db: ReturnType<typeof libDbOf>,
  target: HoldTarget,
): Promise<{ sources: Source[]; absent: string[] }> {
  if ("fileIds" in target) {
    const found: Source[] = [];
    const absent: string[] = [];
    for (const id of target.fileIds) {
      const lib = await db
        .prepare("SELECT id, user_id, r2_key, sha256 FROM library_file WHERE id = ?1 AND status != 'purged'")
        .bind(id)
        .first<{
          id: string;
          user_id: string;
          r2_key: string;
          sha256: string | null;
        }>();
      if (lib) {
        found.push({
          fileId: lib.id,
          ownerId: lib.user_id,
          bucket: "library",
          key: lib.r2_key,
          sha256: lib.sha256,
        });
        continue;
      }
      // A guest file is named by its `guest_item.id`, or by the session id of a single-file drop (`guest_file`).
      const guest = await db
        .prepare(
          `SELECT id, r2_key, sha256 FROM guest_item WHERE id = ?1 AND deleted_at IS NULL
           UNION ALL SELECT session_id, r2_key, sha256 FROM guest_file WHERE session_id = ?1 AND deleted_at IS NULL LIMIT 1`,
        )
        .bind(id)
        .first<{ id: string; r2_key: string; sha256: string }>();
      if (guest) {
        found.push({
          fileId: guest.id,
          ownerId: null,
          bucket: "guest",
          key: guest.r2_key,
          sha256: guest.sha256,
        });
      } else {
        absent.push(id);
      }
    }
    return { sources: found, absent };
  }
  const { results } = await db
    .prepare(
      `SELECT id, user_id, r2_key, sha256 FROM library_file WHERE user_id = ?1 AND created_at >= ?2 AND created_at <= ?3
         AND status != 'purged' ORDER BY created_at, id`,
    )
    .bind(target.userId, target.from, target.to)
    .all<{
      id: string;
      user_id: string;
      r2_key: string;
      sha256: string | null;
    }>();
  return {
    sources: results.map((r) => ({
      fileId: r.id,
      ownerId: r.user_id,
      bucket: "library",
      key: r.r2_key,
      sha256: r.sha256,
    })),
    absent: [],
  };
}

export interface HoldReport {
  /** Files with a live hold after this call whose copy is in place. */
  held: { fileId: string; holdId: string }[];
  /** Files named but not found, or whose source object is gone. */
  missing: string[];
  more: boolean;
}

/**
 * Holds up to ten files for a report. A file already held for the same report is not held twice, and a hold whose copy
 * is missing is copied again, so a retried call finishes what a crashed one began.
 */
export async function holdFiles(
  env: { DB: unknown; LIBRARY: unknown; GUEST_FILES: unknown },
  options: { reportId: string; target: HoldTarget },
  now: number,
  newId: () => string = newRef,
): Promise<HoldReport> {
  const db = libDbOf(env.DB);
  const buckets: Record<Source["bucket"], LibraryBucket> = {
    library: bucketOf(env.LIBRARY),
    guest: bucketOf(env.GUEST_FILES),
  };
  const { sources, absent } = await sourcesOf(db, options.target);
  const report: HoldReport = { held: [], missing: [], more: false };
  const markCopied = (holdId: string) =>
    db.prepare("UPDATE hold SET copied_at = ?2 WHERE id = ?1 AND copied_at IS NULL").bind(holdId, now).run();
  // A file already purged stays held when its copy was made; any other named id is reported, never dropped. A pending
  // row whose copy exists is settled, and one with no copy and no file is deleted, since nothing is left to hold.
  for (const id of absent) {
    const existing = await db
      .prepare("SELECT id, copied_at FROM hold WHERE file_id = ?1 AND report_id = ?2")
      .bind(id, options.reportId)
      .first<{ id: string; copied_at: number | null }>();
    if (existing && (await buckets.library.head(holdKey(existing.id)))) {
      await markCopied(existing.id);
      report.held.push({ fileId: id, holdId: existing.id });
      continue;
    }
    if (existing && existing.copied_at === null)
      await db.prepare("DELETE FROM hold WHERE id = ?1").bind(existing.id).run();
    report.missing.push(id);
  }
  let copies = 0;
  for (const source of sources) {
    const existing = await db
      .prepare("SELECT id, copied_at FROM hold WHERE file_id = ?1 AND report_id = ?2")
      .bind(source.fileId, options.reportId)
      .first<{ id: string; copied_at: number | null }>();
    // A copy that is there is the hold, whether or not a crash left the row pending before it was marked.
    if (existing && (await buckets.library.head(holdKey(existing.id)))) {
      await markCopied(existing.id);
      report.held.push({ fileId: source.fileId, holdId: existing.id });
      continue;
    }
    if (copies === HOLD_BATCH) {
      report.more = true;
      break;
    }
    // The source is read first: a file with nothing to copy leaves no row, since a pending row stops its purge.
    const original = await buckets[source.bucket].get(source.key);
    if (!original) {
      if (existing) await db.prepare("DELETE FROM hold WHERE id = ?1").bind(existing.id).run();
      report.missing.push(source.fileId);
      continue;
    }
    const holdId = existing?.id ?? newId();
    // The row is pending (`copied_at` NULL) from here until the copy exists, and the purge claim refuses a pending file.
    if (existing) {
      await db.prepare("UPDATE hold SET copied_at = NULL WHERE id = ?1").bind(holdId).run();
    } else {
      await db
        .prepare(
          `INSERT INTO hold (id, file_id, owner_user_id, bucket, r2_key, sha256, report_id, created_at, release_after)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
        )
        .bind(
          holdId,
          source.fileId,
          source.ownerId,
          "library",
          holdKey(holdId),
          source.sha256,
          options.reportId,
          now,
          now + YEAR_MS,
        )
        .run();
    }
    try {
      await buckets.library.put(holdKey(holdId), original.body);
    } catch (error) {
      // A source that is gone (a guest file past its day) leaves nothing to hold, and no row may say so. Any other
      // failure leaves the row pending, which keeps the file from a purge, and the retry copies again.
      if (await buckets[source.bucket].head(source.key)) throw error;
      await db.prepare("DELETE FROM hold WHERE id = ?1").bind(holdId).run();
      report.missing.push(source.fileId);
      continue;
    }
    await db.prepare("UPDATE hold SET copied_at = ?2 WHERE id = ?1").bind(holdId, now).run();
    copies++;
    report.held.push({ fileId: source.fileId, holdId });
  }
  return report;
}

const SETTLE_BATCH = 20;
/** A pending row younger than this may be a copy still in flight; an older one with no copy was left by a crash. */
const IN_FLIGHT_MS = 15 * MINUTE_MS;
/**
 * A copy that fails backs off (an hour, doubling, a day at most) so newer rows get the batch; after this many it is left
 * pending, which keeps the purge claim refusing the file, until `holdFiles` for the same report copies it.
 */
const MAX_COPY_ATTEMPTS = 8;

/**
 * Settles pending rows nobody retried (a crash, or a row from before `copied_at`): a copy that exists is marked, a
 * copy that is missing is made again from its source, and a row whose source is gone is deleted, since nothing is left
 * to hold. Bounded per call; the hourly cron runs it.
 */
export async function settleHolds(
  env: { DB: unknown; LIBRARY: unknown; GUEST_FILES: unknown },
  now: number,
): Promise<{ settled: number; more: boolean }> {
  const db = libDbOf(env.DB);
  const buckets: Record<Source["bucket"], LibraryBucket> = {
    library: bucketOf(env.LIBRARY),
    guest: bucketOf(env.GUEST_FILES),
  };
  const { results } = await db
    .prepare(
      `SELECT id, file_id, created_at, attempts FROM hold
       WHERE copied_at IS NULL AND attempts < ?3 AND next_at <= ?1 ORDER BY next_at, created_at, id LIMIT ?2`,
    )
    .bind(now, SETTLE_BATCH, MAX_COPY_ATTEMPTS)
    .all<{ id: string; file_id: string; created_at: number; attempts: number }>();
  let settled = 0;
  for (const row of results) {
    const done = () =>
      db.prepare("UPDATE hold SET copied_at = ?2 WHERE id = ?1 AND copied_at IS NULL").bind(row.id, now);
    if (await buckets.library.head(holdKey(row.id))) {
      await done().run();
      settled++;
      continue;
    }
    if (row.created_at > now - IN_FLIGHT_MS) continue;
    const [source] = (await sourcesOf(db, { fileIds: [row.file_id] })).sources;
    const original = source ? await buckets[source.bucket].get(source.key) : null;
    if (!original) {
      await db.prepare("DELETE FROM hold WHERE id = ?1 AND copied_at IS NULL").bind(row.id).run();
      settled++;
      continue;
    }
    try {
      await buckets.library.put(holdKey(row.id), original.body);
    } catch {
      const attempts = row.attempts + 1;
      await db
        .prepare("UPDATE hold SET attempts = ?2, next_at = ?3 WHERE id = ?1 AND copied_at IS NULL")
        .bind(row.id, attempts, now + Math.min(HOUR_MS * 2 ** row.attempts, DAY_MS))
        .run();
      if (attempts === MAX_COPY_ATTEMPTS) console.log(JSON.stringify({ evt: "hold_stuck", holdId: row.id }));
      continue;
    }
    await done().run();
    settled++;
  }
  return { settled, more: results.length === SETTLE_BATCH };
}

/** Holds past their release time: the copy first, then the row, so a crash leaves a row that names the copy. */
export async function releaseHolds(
  env: { DB: unknown; LIBRARY: unknown },
  now: number,
): Promise<{ released: number; more: boolean }> {
  const db = libDbOf(env.DB);
  const bucket = bucketOf(env.LIBRARY);
  const { results } = await db
    .prepare("SELECT id FROM hold WHERE release_after <= ?1 ORDER BY id LIMIT ?2")
    .bind(now, RELEASE_BATCH)
    .all<{ id: string }>();
  for (const { id } of results) {
    await bucket.delete(holdKey(id));
    await db.prepare("DELETE FROM hold WHERE id = ?1").bind(id).run();
  }
  return { released: results.length, more: results.length === RELEASE_BATCH };
}
