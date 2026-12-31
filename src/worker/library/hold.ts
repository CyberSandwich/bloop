// The NCA hold (OSA-02, LIB-11): a reported file is copied to the library bucket under `h/`, outside the user's prefix
// and every purge. Each report that needs a file has its own `hold` row (a member's hold has no report); the rows of a
// file share one object, `r2_key`, which goes with the last of them. A row is written once the source is known to exist and is pending (`copied_at` NULL)
// until the copy is made, so a copy is never untracked and the purge claim refuses a file whose copy is pending. Never
// the guest bucket: its one-day expiry is bucket-wide.

import { DAY_MS, GIB, HOUR_MS, MINUTE_MS } from "../../../public/js/shared/units.js";
import type { BatchDb, Statement } from "../auth/db.ts";
import { newRef } from "../ids.ts";
import { bucketOf, type LibraryBucket } from "./bucket.ts";
import { mayDelete } from "./restore-guard.ts";
import { libDbOf } from "./store.ts";

const YEAR_MS = 365 * DAY_MS;
/**
 * How long a copy is kept: a year for child abuse and for a report filed with the National Crime Agency, else this.
 * The copy a disable makes is kept a year whatever the category. The privacy notice must give both periods.
 */
const SHORT_HOLD_MS = 14 * DAY_MS;
export const holdPeriod = (category: string, filed = false): number =>
  filed || category === "child_safety" ? YEAR_MS : SHORT_HOLD_MS;
/**
 * All copies together, members' and guests'. Reports come from anyone, so what they make by themselves is bounded; an
 * admin's Hold, Disable and filing have no limit. At $0.015 a GB-month the whole of it is $0.16.
 */
export const COPIES_MAX_BYTES = 10 * GIB;
/** What a report's own copy may fill the total up to: half is kept for child-safety reports. */
export const copyLimit = (category: string): number =>
  category === "child_safety" ? COPIES_MAX_BYTES : COPIES_MAX_BYTES / 2;
/** Each object once, however many rows share it. */
const COPIED_BYTES = "(SELECT coalesce(sum(bytes), 0) FROM (SELECT max(bytes) AS bytes FROM hold GROUP BY r2_key))";

/** Whether an ordinary report's copy of a file of `largest` bytes would be refused. */
export async function ordinaryCopiesFull(env: { DB: unknown }, largest: number): Promise<boolean> {
  const row = await libDbOf(env.DB)
    .prepare(`SELECT ${COPIED_BYTES} + ?1 > ?2 AS full`)
    .bind(largest, copyLimit("other"))
    .first<{ full: number }>();
  return row?.full === 1;
}
/** One call copies at most this many; the caller loops while `more`. */
const HOLD_BATCH = 10;
const RELEASE_BATCH = 50;

export type HoldTarget =
  | { fileIds: readonly string[] }
  /** Every file the user created in [from, to], the window form of regulation 8(2), and `also` of theirs, whenever made. */
  | { userId: string; from: number; to: number; also?: string | null };

interface Source {
  fileId: string;
  ownerId: string | null;
  bucket: "library" | "guest";
  key: string;
  sha256: string | null;
  bytes: number;
}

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
        .prepare("SELECT id, user_id, r2_key, sha256, bytes FROM library_file WHERE id = ?1 AND status != 'purged'")
        .bind(id)
        .first<{
          id: string;
          user_id: string;
          r2_key: string;
          sha256: string | null;
          bytes: number;
        }>();
      if (lib) {
        found.push({
          fileId: lib.id,
          ownerId: lib.user_id,
          bucket: "library",
          key: lib.r2_key,
          sha256: lib.sha256,
          bytes: lib.bytes,
        });
        continue;
      }
      const guest = await db
        .prepare("SELECT id, r2_key, sha256, bytes FROM guest_item WHERE id = ?1 AND deleted_at IS NULL")
        .bind(id)
        .first<{ id: string; r2_key: string; sha256: string; bytes: number }>();
      if (guest) {
        found.push({
          fileId: guest.id,
          ownerId: null,
          bucket: "guest",
          key: guest.r2_key,
          sha256: guest.sha256,
          bytes: guest.bytes,
        });
      } else {
        absent.push(id);
      }
    }
    return { sources: found, absent };
  }
  const { results } = await db
    .prepare(
      `SELECT id, user_id, r2_key, sha256, bytes FROM library_file WHERE user_id = ?1 AND (created_at BETWEEN ?2 AND ?3 OR id = ?4)
         AND status != 'purged' ORDER BY created_at, id`,
    )
    .bind(target.userId, target.from, target.to, target.also ?? null)
    .all<{
      id: string;
      user_id: string;
      r2_key: string;
      sha256: string | null;
      bytes: number;
    }>();
  return {
    sources: results.map((r) => ({
      fileId: r.id,
      ownerId: r.user_id,
      bucket: "library",
      key: r.r2_key,
      sha256: r.sha256,
      bytes: r.bytes,
    })),
    absent: [],
  };
}

export interface HoldReport {
  /** Files with a live hold after this call whose copy is in place. */
  held: { fileId: string; holdId: string }[];
  /** Files named but not found, or whose source object is gone. */
  missing: string[];
  /** Files left with no copy because the limit is full. */
  refused: string[];
  more: boolean;
}

/** `report.copy_refused` where a file it held was gone before there was a copy: final. 1 is the room for copies, full then. */
export const COPY_GONE = 2;
/** Ends pending rows that have nothing left to copy, and says so on their reports. The last answer is the delete's. */
const dropGone = (db: ReturnType<typeof libDbOf>, of: "id" | "file_id", value: string) => {
  const rows = `FROM hold WHERE ${of} = ?1 AND copied_at IS NULL`;
  return db.batch([
    db
      .prepare(
        `UPDATE report SET copy_refused = ${COPY_GONE} WHERE id IN (SELECT report_id ${rows} AND release_after > 0)`,
      )
      .bind(value),
    db.prepare(`DELETE ${rows}`).bind(value),
  ]);
};

/**
 * Holds up to ten files for a report, for `keepMs` (a year by default). The report gets its own row for each, on the
 * file's one object, and a later call only ever lengthens it. A copy that is missing is made again, so a retried call
 * finishes what a crashed one began. `pendingOnly` writes the rows and leaves the copying to a later call.
 */
export async function holdFiles(
  env: { DB: unknown; LIBRARY: unknown; GUEST_FILES: unknown },
  options: {
    reportId: string | null;
    target: HoldTarget;
    keepMs?: number;
    maxBytes?: number;
    pendingOnly?: boolean;
  },
  now: number,
  newId: () => string = newRef,
): Promise<HoldReport> {
  const db = libDbOf(env.DB);
  const buckets: Record<Source["bucket"], LibraryBucket> = {
    library: bucketOf(env.LIBRARY),
    guest: bucketOf(env.GUEST_FILES),
  };
  const { sources, absent } = await sourcesOf(db, options.target);
  const report: HoldReport = { held: [], missing: [], refused: [], more: false };
  const until = now + (options.keepMs ?? YEAR_MS);
  const anyRow = (fileId: string) =>
    db
      .prepare(
        "SELECT r2_key FROM hold WHERE file_id = ?1 AND release_after > 0 ORDER BY copied_at IS NULL, id LIMIT 1",
      )
      .bind(fileId)
      .first<{ r2_key: string }>();
  /** This report's row for the file, made on the file's object where one exists; `fresh` may start a new object. */
  const ownRow = async (fileId: string, fresh: Source | null) => {
    const mine = () =>
      db
        .prepare(
          "SELECT id, r2_key FROM hold WHERE file_id = ?1 AND report_id IS ?2 AND release_after > 0 ORDER BY copied_at IS NULL, id LIMIT 1",
        )
        .bind(fileId, options.reportId)
        .first<{ id: string; r2_key: string }>();
    await db
      .prepare(
        "UPDATE hold SET release_after = ?3 WHERE file_id = ?1 AND report_id IS ?2 AND release_after > 0 AND release_after < ?3",
      )
      .bind(fileId, options.reportId, until)
      .run();
    const own = await mine();
    if (own) return own;
    const share = () =>
      db
        .prepare(
          `INSERT INTO hold (id, file_id, owner_user_id, bucket, r2_key, sha256, report_id, created_at, release_after, copied_at, bytes)
           SELECT ?1, file_id, owner_user_id, bucket, r2_key, sha256, ?3, ?4, ?5, copied_at, bytes FROM hold
           WHERE file_id = ?2 AND release_after > 0 ORDER BY copied_at IS NULL, id LIMIT 1`,
        )
        .bind(newId(), fileId, options.reportId, now, until)
        .run();
    if ((await share()).meta.changes === 0 && fresh) {
      // The first row of a file is checked in the insert itself, so holds at once make one object and never pass the cap.
      const id = newId();
      const made = await db
        .prepare(
          `INSERT INTO hold (id, file_id, owner_user_id, bucket, r2_key, sha256, report_id, created_at, release_after, bytes)
           SELECT ?1, ?2, ?3, 'library', ?4, ?5, ?6, ?7, ?8, ?9 WHERE NOT EXISTS (SELECT 1 FROM hold WHERE file_id = ?2 AND release_after > 0)
             AND ${COPIED_BYTES} + ?9 <= ?10`,
        )
        .bind(
          id,
          fileId,
          fresh.ownerId,
          `h/${id}`,
          fresh.sha256,
          options.reportId,
          now,
          until,
          fresh.bytes,
          options.maxBytes ?? Number.MAX_SAFE_INTEGER,
        )
        .run();
      if (made.meta.changes === 0) await share();
    }
    return mine();
  };
  const markCopied = (key: string) =>
    db.prepare("UPDATE hold SET copied_at = ?2 WHERE r2_key = ?1 AND copied_at IS NULL").bind(key, now).run();
  /** Takes the report's row where the file's copy is in place; false where there is none yet. */
  const onCopy = async (fileId: string) => {
    const any = await anyRow(fileId);
    if (!any || !(await buckets.library.head(any.r2_key))) return false;
    const row = await ownRow(fileId, null);
    if (!row) return false;
    // A copy that is there is the hold, whether or not a crash left a row pending before it was marked.
    await markCopied(row.r2_key);
    report.held.push({ fileId, holdId: row.id });
    return true;
  };
  // Nothing left to copy: a pending row could never be met.
  const dropPending = (fileId: string) => dropGone(db, "file_id", fileId);
  // A file already purged stays held when its copy was made; any other named id is reported, never dropped.
  for (const id of absent) {
    if (await onCopy(id)) continue;
    await dropPending(id);
    report.missing.push(id);
  }
  let copies = 0;
  for (const source of sources) {
    if (await onCopy(source.fileId)) continue;
    if (copies === HOLD_BATCH) {
      report.more = true;
      break;
    }
    // The source is looked at first: a file with nothing to copy leaves no row, since a pending row stops its purge.
    const from = buckets[source.bucket];
    const original = options.pendingOnly ? null : await from.get(source.key);
    if (!original && !(options.pendingOnly && (await from.head(source.key)))) {
      await dropPending(source.fileId);
      report.missing.push(source.fileId);
      continue;
    }
    // The row is pending (`copied_at` NULL) from here until the copy exists: no purge takes the file meanwhile.
    const row = await ownRow(source.fileId, source);
    if (!row) {
      report.refused.push(source.fileId);
      continue;
    }
    if (!original) continue;
    await db.prepare("UPDATE hold SET copied_at = NULL WHERE r2_key = ?1").bind(row.r2_key).run();
    try {
      await buckets.library.put(row.r2_key, original.body);
    } catch (error) {
      // A source that is gone (a guest file past its day) leaves nothing to hold, and no row may say so. Any other
      // failure leaves the row pending, which keeps the file from a purge, and the retry copies again.
      if (await from.head(source.key)) throw error;
      // Another call may have copied it meanwhile; its rows stay.
      if (await onCopy(source.fileId)) continue;
      await dropPending(source.fileId);
      report.missing.push(source.fileId);
      continue;
    }
    await markCopied(row.r2_key);
    copies++;
    report.held.push({ fileId: source.fileId, holdId: row.id });
  }
  return report;
}

/**
 * Holds files for a report for a year within the caller's own batch, by SQL alone, so what the hold goes with never waits
 * for a copy. `files` is SQL that yields their ids. A row shares the file's object where it has one and is pending until
 * `holdFiles` or the hourly job has made the copy; what the report had put off is due again. `parked` puts the new rows off
 * to their own end, and they count no bytes: reports come from anyone and would use up the room for copies.
 */
export function pendHolds(
  db: BatchDb,
  reportId: string | null,
  files: { sql: string; binds: readonly unknown[] },
  now: number,
  guard: { sql: string; binds: readonly unknown[] },
  parked = false,
): Statement[] {
  const until = now + YEAR_MS;
  const id = newRef();
  const insert = db
    .prepare(
      `INSERT INTO hold (id, file_id, owner_user_id, bucket, r2_key, sha256, report_id, created_at, release_after, copied_at, next_at, bytes)
       SELECT ? || '-' || f.id, f.id, f.user_id, 'library', coalesce(o.r2_key, 'h/' || ? || '-' || f.id), f.sha256, ?, ?, ?,
         o.copied_at, ?, CASE WHEN ? AND o.copied_at IS NULL THEN 0 ELSE f.bytes END
       FROM library_file f LEFT JOIN hold o ON o.id =
         (SELECT h.id FROM hold h WHERE h.file_id = f.id AND h.release_after > 0 ORDER BY h.copied_at IS NULL, h.id LIMIT 1)
       WHERE f.id IN (${files.sql}) AND f.status != 'purged'
         AND NOT EXISTS (SELECT 1 FROM hold h WHERE h.file_id = f.id AND h.report_id IS ? AND h.release_after > 0) AND ${guard.sql}`,
    )
    .bind(id, id, reportId, now, until, parked ? until : 0, parked ? 1 : 0, ...files.binds, reportId, ...guard.binds);
  if (parked) return [insert];
  const wake = db
    .prepare(
      `UPDATE hold SET next_at = 0, attempts = 0, release_after = max(release_after, ?),
         bytes = coalesce((SELECT bytes FROM library_file f WHERE f.id = hold.file_id), bytes)
       WHERE report_id = ? AND copied_at IS NULL AND release_after > 0 AND ${guard.sql}`,
    )
    .bind(until, reportId, ...guard.binds);
  return [wake, insert];
}

/**
 * Keeps a report's copies until a year after its NCA filing, never less than they had. It runs in the filing's batch,
 * after the write that stamps `nca_filed_at`. A copy made after the filing already outlasts it.
 */
export const extendHolds = (db: BatchDb, reportId: string): Statement =>
  db
    .prepare(
      `UPDATE hold SET release_after = report.nca_filed_at + ?2 FROM report
       WHERE report.id = ?1 AND hold.report_id = ?1 AND hold.release_after > 0
         AND hold.release_after < report.nca_filed_at + ?2`,
    )
    .bind(reportId, YEAR_MS);

/** Over `report`: a copy is due and still to be made. What a report alone has put off is not (`pendHolds`). */
export const COPY_OWED = (now: string): string =>
  `EXISTS (SELECT 1 FROM hold h WHERE h.report_id = report.id AND h.copied_at IS NULL AND h.release_after > ${now}
    AND h.next_at < h.release_after)`;

/**
 * Ends one report's holds, or a member's, as a change for `loggedBatch`; the next clean-up deletes what no other row
 * names. A report filed with the National Crime Agency keeps its holds, since the law does; a child-safety report's end
 * only from that report, never with the member.
 */
export function holdRelease(db: BatchDb, of: { userId: string } | { reportId: string }, now: number) {
  // Positional binds only: `loggedBatch` splices the condition after its own, so a numbered one would read the wrong value.
  const [scope, id, kept] =
    "userId" in of
      ? ["owner_user_id = ?", of.userId, "(r.nca_ref IS NOT NULL OR r.category = 'child_safety')"]
      : ["report_id = ?", of.reportId, "r.nca_ref IS NOT NULL"];
  const due = `${scope} AND release_after > ? AND NOT EXISTS (SELECT 1 FROM report r WHERE r.id = hold.report_id AND ${kept})`;
  return {
    when: { sql: `EXISTS (SELECT 1 FROM hold WHERE ${due})`, binds: [id, now] },
    write: db.prepare(`UPDATE hold SET release_after = ? WHERE ${due}`).bind(now, id, now),
  };
}

/** A copy that failed, for the admins to hear of; `lost` when the original is gone and nothing is held. */
export interface FailedCopy {
  holdId: string;
  reportId: string | null;
  lost: boolean;
}

const SETTLE_BATCH = 20;
/** A pending row younger than this may be a copy still in flight; an older one with no copy was left by a crash. */
const IN_FLIGHT_MS = 15 * MINUTE_MS;
/**
 * A copy that fails backs off (an hour, doubling, a day at most) so newer rows get the batch, and goes on once a day. Its
 * hold outlasts the next try, so it ends with the copy or when an admin ends it, never by itself. After this many tries it
 * is logged as stuck and the guest sweep spares the original no longer.
 */
export const MAX_COPY_ATTEMPTS = 8;

/**
 * Settles pending rows nobody retried (a crash, or a row from before `copied_at`): a copy that exists is marked, a
 * copy that is missing is made again from its source, and a row whose source is gone is deleted, since nothing is left
 * to hold. Bounded per call; the hourly cron runs it.
 */
export async function settleHolds(
  env: { DB: unknown; LIBRARY: unknown; GUEST_FILES: unknown },
  now: number,
  failed: (copy: FailedCopy) => Promise<void> = async () => {},
): Promise<{ settled: number; more: boolean }> {
  const db = libDbOf(env.DB);
  const buckets: Record<Source["bucket"], LibraryBucket> = {
    library: bucketOf(env.LIBRARY),
    guest: bucketOf(env.GUEST_FILES),
  };
  const { results } = await db
    .prepare(
      `SELECT id, file_id, report_id, r2_key, created_at, release_after, attempts FROM hold
       WHERE copied_at IS NULL AND release_after > 0 AND next_at <= ?1 ORDER BY next_at, created_at, id LIMIT ?2`,
    )
    .bind(now, SETTLE_BATCH)
    .all<{
      id: string;
      file_id: string;
      report_id: string | null;
      r2_key: string;
      created_at: number;
      release_after: number;
      attempts: number;
    }>();
  let settled = 0;
  for (const row of results) {
    // A pending row this young may be a copy still in flight.
    const young = row.created_at > now - IN_FLIGHT_MS;
    let gone = false;
    try {
      if (!(await buckets.library.head(row.r2_key))) {
        if (young) continue;
        const [source] = (await sourcesOf(db, { fileIds: [row.file_id] })).sources;
        const original = source ? await buckets[source.bucket].get(source.key) : null;
        if (original) await buckets.library.put(row.r2_key, original.body);
        else gone = true;
      }
    } catch {
      if (young) continue;
      const attempts = row.attempts + 1;
      await db
        .prepare(
          // Only a hold that is still as it was read, and not over: one that an admin ended meanwhile stays ended.
          `UPDATE hold SET attempts = ?2, next_at = ?3, release_after =
             CASE WHEN release_after = ?4 AND ?4 > ?5 THEN max(release_after, ?3 + ${DAY_MS}) ELSE release_after END
           WHERE id = ?1 AND copied_at IS NULL`,
        )
        .bind(row.id, attempts, now + Math.min(HOUR_MS * 2 ** row.attempts, DAY_MS), row.release_after, now)
        .run();
      if (attempts === MAX_COPY_ATTEMPTS) console.log(JSON.stringify({ evt: "hold_stuck", holdId: row.id }));
      // At the first failure: a guest's original goes within hours. The tries after it are no news, the report's row says
      // that its copy is missing.
      if (attempts === 1) await failed({ holdId: row.id, reportId: row.report_id, lost: false });
      continue;
    }
    settled++;
    if (gone) {
      const dropped = (await dropGone(db, "id", row.id)).at(-1);
      if (!dropped?.meta.changes) continue;
      console.log(JSON.stringify({ evt: "hold_lost", holdId: row.id }));
      await failed({ holdId: row.id, reportId: row.report_id, lost: true });
      continue;
    }
    await db
      .prepare("UPDATE hold SET copied_at = ?2 WHERE r2_key = ?1 AND copied_at IS NULL")
      .bind(row.r2_key, now)
      .run();
  }
  return { settled, more: results.length === SETTLE_BATCH };
}

/**
 * Holds past their release time. An object goes only with its last row, which is claimed first (`release_after` 0) in
 * the one statement that sees no other: nothing above joins or extends a claimed row, so no new hold can point at an
 * object that is going. Then the object, then the row, so a crash leaves a claimed row that names it for the next run.
 */
export async function releaseHolds(
  env: { DB: unknown; LIBRARY: unknown },
  now: number,
): Promise<{ released: number; more: boolean }> {
  if (!(await mayDelete(env))) return { released: 0, more: false };
  const db = libDbOf(env.DB);
  const bucket = bucketOf(env.LIBRARY);
  const { results } = await db
    .prepare("SELECT id, r2_key FROM hold WHERE release_after <= ?1 ORDER BY id LIMIT ?2")
    .bind(now, RELEASE_BATCH)
    .all<{ id: string; r2_key: string }>();
  const other = "EXISTS (SELECT 1 FROM hold o WHERE o.r2_key = hold.r2_key AND o.id != hold.id)";
  let released = 0;
  for (const { id, r2_key } of results) {
    // Both writes read `release_after` again: an NCA filing since the select keeps the copy (`extendHolds`).
    const claimed = await db
      .prepare(`UPDATE hold SET release_after = 0 WHERE id = ?1 AND release_after <= ?2 AND NOT ${other}`)
      .bind(id, now)
      .run();
    if (claimed.meta.changes > 0) await bucket.delete(r2_key);
    const gone = await db
      .prepare(`DELETE FROM hold WHERE id = ?1 AND (release_after = 0 OR (release_after <= ?2 AND ${other}))`)
      .bind(id, now)
      .run();
    released += gone.meta.changes;
  }
  return { released, more: results.length === RELEASE_BATCH };
}
