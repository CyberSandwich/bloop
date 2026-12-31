// Due files, purged in two passes (LIB-08). The R2 prefix is listed and emptied, never read back from D1, so
// keys nobody recorded go too. Bytes go before rows: a crash leaves a row over an empty prefix, which the next run clears.

import { followLibrary } from "../public/follow.ts";
import { keepPublic } from "../public/keep.ts";
import { bucketOf, type LibraryBucket } from "./bucket.ts";
import { linkPrefix } from "./link-store.ts";
import { mayDelete } from "./restore-guard.ts";
import { countedFile, libDbOf, marks } from "./store.ts";
import { dropDueFolders } from "./trash.ts";

/** The longest a conversion can still write after it was cancelled: its lease plus a minute. Pass 2 waits this long. */
export const LATE_WRITE_WINDOW_MS = 1_860_000;
const LIST_PAGE = 1000;
const ROW_BATCH = 50;

/** How much R2 listing one run may do, so a run ends inside the Worker's limits and the rest waits for the next. */
export interface Budget {
  rounds: number;
}

const filePrefix = (userId: string, fileId: string): string => `u/${userId}/${fileId}/`;

/** Where a version's original lives (the key convert/keys.ts strips back to the prefix). */
export const originalKey = (userId: string, fileId: string, version = 1): string =>
  `${filePrefix(userId, fileId)}v${version}/orig`;

/** Empties `prefix` in rounds of 1,000. True when the budget ran out with keys possibly left. */
export async function deletePrefix(bucket: LibraryBucket, prefix: string, budget: Budget): Promise<boolean> {
  while (budget.rounds > 0) {
    const page = await bucket.list({ prefix, limit: LIST_PAGE });
    if (page.objects.length === 0) return false;
    await bucket.delete(page.objects.map((o) => o.key));
    budget.rounds--;
  }
  return true;
}

interface Due {
  id: string;
  user_id: string;
  bytes: number;
  status: string;
}

export interface PurgeDeps {
  /** V2's stop for a running conversion of this file. */
  cancelConversion(fileId: string): Promise<void>;
  /** Whether the user's export lease is live: such a user's files stay until it ends. */
  exporting(userId: string): Promise<boolean>;
  now(): number;
}

export interface PurgeReport {
  purged: number;
  more: boolean;
  /** Owners whose bytes were released, so their open pages can refetch the quota. */
  freed: string[];
  /** When the soonest pass 2 of the run's owner falls due (a `userId` run only), so the caller can arm its alarm for it. */
  nextPass2: number | null;
}

const MAX_SELECTS = 5;
const MAX_SKIPPED = 90;

/**
 * SQL true of a live hold whose copy is not yet made: the bytes must stay until `copied_at` is set (OSA-02). Takes the
 * number of the bound parameter that holds now. Not a const: seams/guest-drop/r2.ts builds SQL with it on load.
 */
export function pendingHold(nowParam: number): string {
  return `release_after > ?${nowParam} AND copied_at IS NULL`;
}

/** Whether this file, or any file of this owner, has a pending hold. */
export async function holdPending(env: { DB: unknown }, where: "file" | "owner", id: string, now: number) {
  const row = await libDbOf(env.DB)
    .prepare(
      `SELECT 1 AS n FROM hold WHERE ${where === "file" ? "file_id" : "owner_user_id"} = ?1 AND ${pendingHold(2)} LIMIT 1`,
    )
    .bind(id, now)
    .first<{ n: number }>();
  return row !== null;
}

/**
 * The due rows a run may act on. An owner with a live export or whose public page could not be brought in step, or a
 * file whose hold copy is pending, is left out of the query and the window refilled, so one such owner can never fill
 * the window and starve the rest.
 */
async function dueBatch(
  env: { DB: unknown; LIBRARY: unknown },
  userId: string | undefined,
  now: number,
  deps: PurgeDeps,
): Promise<{ batch: Due[]; full: boolean }> {
  const db = libDbOf(env.DB);
  const skipUsers = new Set<string>();
  const skipFiles = new Set<string>();
  const cleared = new Set<string>();
  for (let attempt = 1; ; attempt++) {
    const fixed = userId === undefined ? 2 : 3;
    const users = [...skipUsers];
    const files = [...skipFiles];
    const { results } = await db
      .prepare(
        `SELECT f.id, f.user_id, f.bytes, f.status FROM library_file f JOIN app_user u ON u.id = f.user_id
         WHERE f.purge_after IS NOT NULL AND f.purge_after <= ?1 AND u.suspended_at IS NULL AND u.status != 'purging'
           ${userId === undefined ? "" : "AND f.user_id = ?3"}
           ${users.length ? `AND f.user_id NOT IN (${marks(fixed + 1, users.length)})` : ""}
           ${files.length ? `AND f.id NOT IN (${marks(fixed + 1 + users.length, files.length)})` : ""}
         ORDER BY f.purge_after, f.id LIMIT ?2`,
      )
      .bind(now, ROW_BATCH, ...(userId === undefined ? [] : [userId]), ...users, ...files)
      .all<Due>();
    const batch: Due[] = [];
    for (const row of results) {
      // What is still open to visitors keeps its original: nothing public outlives it.
      if (!cleared.has(row.user_id) && ((await deps.exporting(row.user_id)) || !(await keepPublic(env, row.user_id)))) {
        skipUsers.add(row.user_id);
        continue;
      }
      cleared.add(row.user_id);
      if (row.status !== "purged" && (await holdPending(env, "file", row.id, now))) {
        skipFiles.add(row.id);
        continue;
      }
      batch.push(row);
    }
    const full = results.length === ROW_BATCH;
    const skipped = skipUsers.size + skipFiles.size;
    if (batch.length === results.length || !full || attempt === MAX_SELECTS || skipped > MAX_SKIPPED) {
      return { batch, full: full && batch.length > 0 };
    }
  }
}

/**
 * Due links: the asset prefix first, then the row, so a crash leaves a row over an empty prefix that the next run clears.
 * A link holds no quota bytes, so one pass is enough. Suspended and purging owners keep theirs, as files do.
 */
async function purgeDueLinks(
  env: { DB: unknown; LIBRARY: unknown },
  options: { userId?: string; budget: Budget },
  now: number,
): Promise<{ purged: number; more: boolean }> {
  const db = libDbOf(env.DB);
  const { results } = await db
    .prepare(
      `SELECT l.id, l.user_id FROM library_link l JOIN app_user u ON u.id = l.user_id
       WHERE l.purge_after IS NOT NULL AND l.purge_after <= ?1 AND u.suspended_at IS NULL AND u.status != 'purging'
         ${options.userId === undefined ? "" : "AND l.user_id = ?3"}
       ORDER BY l.purge_after, l.id LIMIT ?2`,
    )
    .bind(now, ROW_BATCH, ...(options.userId === undefined ? [] : [options.userId]))
    .all<{ id: string; user_id: string }>();
  let purged = 0;
  const closed = new Map<string, boolean>();
  for (const row of results) {
    if (!closed.has(row.user_id)) closed.set(row.user_id, await keepPublic(env, row.user_id));
    if (!closed.get(row.user_id)) continue;
    if (await deletePrefix(bucketOf(env.LIBRARY), linkPrefix(row.user_id, row.id), options.budget)) {
      return { purged, more: true };
    }
    await db.batch([
      db
        .prepare("DELETE FROM library_link WHERE user_id = ?1 AND id = ?2 AND purge_after <= ?3")
        .bind(row.user_id, row.id, now),
      ...followLibrary(db, row.user_id, now),
    ]);
    purged++;
  }
  // Their dead addresses. What fails here is the sweep's: nothing was open at them any more.
  for (const [userId, ok] of closed) if (ok) await keepPublic(env, userId);
  // A full window of owners left out is not worth coming back to at once.
  return { purged, more: results.length === ROW_BATCH && purged > 0 };
}

/**
 * Pass 1 releases the owner's bytes once and marks the row `purged` with a later due time; pass 2, once that time
 * passes, empties the prefix again (a put already awaiting during pass 1 can still land) and deletes the rows. A racing
 * run finds the status already `purged`, so the bytes drop once (LIB-02 race). Suspended and purging owners are skipped,
 * and so is an owner with a live export, whose snapshot must stay readable. After a database restore nothing is due.
 */
export async function purgeDueFiles(
  env: { DB: unknown; LIBRARY: unknown },
  options: { userId?: string; budget: Budget },
  deps: PurgeDeps,
): Promise<PurgeReport> {
  if (!(await mayDelete(env))) return { purged: 0, more: false, freed: [], nextPass2: null };
  const db = libDbOf(env.DB);
  const now = deps.now();
  const { batch, full } = await dueBatch(env, options.userId, now, deps);
  const report: PurgeReport = { purged: 0, more: full, freed: [], nextPass2: null };
  for (const row of batch) {
    if (row.status === "purged") {
      if (await deletePrefix(bucketOf(env.LIBRARY), filePrefix(row.user_id, row.id), options.budget))
        return { ...report, more: true };
      await db.batch([
        db.prepare("DELETE FROM derived WHERE file_id = ?1 AND owner_kind = 'library'").bind(row.id),
        db.prepare("DELETE FROM hash_job WHERE file_id = ?1").bind(row.id),
        db
          .prepare(
            "DELETE FROM library_file WHERE user_id = ?1 AND id = ?2 AND status = 'purged' AND purge_after <= ?3",
          )
          .bind(row.user_id, row.id, now),
        ...followLibrary(db, row.user_id, now),
      ]);
      await keepPublic(env, row.user_id);
      report.purged++;
      continue;
    }
    await deps.cancelConversion(row.id);
    // The claim comes before any byte goes, and it refuses a file whose hold row was inserted since the batch was read:
    // a hold that starts after the claim finds the row `purged` and reports the file missing instead (hold.ts).
    const [, marked] = await db.batch([
      db
        .prepare(
          `UPDATE app_user SET used_bytes = MAX(used_bytes - ?1, 0) WHERE id = ?2 AND EXISTS (
             SELECT 1 FROM library_file WHERE user_id = ?2 AND id = ?3 AND ${countedFile()} AND purge_after <= ?4)
             AND NOT EXISTS (SELECT 1 FROM hold WHERE file_id = ?3 AND ${pendingHold(4)})`,
        )
        .bind(row.bytes, row.user_id, row.id, now),
      db
        .prepare(
          `UPDATE library_file SET status = 'purged', purge_after = ?4 WHERE user_id = ?1 AND id = ?2 AND status != 'purged'
             AND purge_after <= ?3 AND NOT EXISTS (SELECT 1 FROM hold WHERE file_id = ?2 AND ${pendingHold(3)})`,
        )
        .bind(row.user_id, row.id, now, now + LATE_WRITE_WINDOW_MS),
    ]);
    if (!marked || marked.meta.changes === 0) continue;
    report.freed.push(row.user_id);
    report.purged++;
    if (await deletePrefix(bucketOf(env.LIBRARY), filePrefix(row.user_id, row.id), options.budget))
      return { ...report, more: true };
  }
  const links = await purgeDueLinks(env, options, now);
  report.purged += links.purged;
  report.more ||= links.more;
  // A folder goes once the files and links it held are gone; a run that ran out of budget leaves them to the next.
  await dropDueFolders(db, now, options.userId);
  if (options.userId !== undefined) {
    const next = await db
      .prepare(
        "SELECT MIN(purge_after) AS at FROM library_file WHERE user_id = ?1 AND status = 'purged' AND purge_after > ?2",
      )
      .bind(options.userId, now)
      .first<{ at: number | null }>();
    report.nextPass2 = next?.at ?? null;
  }
  return report;
}
