// The account purge (ADR 0013, steps 0 to 5) and its two backstops: a second prefix delete once a tombstone passes its
// resweep time, and the scan for prefixes whose owner row is gone. A tombstone outlives the database's restore history, so
// an account a restore brings back is purged again. Idempotent and resumable: a crash leaves a `purging`
// row that names what is still to delete, and rows go last (LIB-08). Only keys under `u/<uid>/` are ever listed or
// deleted: holds (`h/`) and tombstones (`purged/`) sit outside it (OSA-02).
import { DAY_MS } from "../../../public/js/shared/units.js";
import { D1AuditLog } from "../audit-d1.ts";
import { type Db, dbOf } from "../auth/db.ts";
import { liveWhere } from "../convert/results.ts";
import { isWithheld } from "../moderation/told.ts";
import { eraseRows } from "../public/follow.ts";
import { judgePublic, namesToErase } from "../public/keep.ts";
import { bucketOf, type LibraryBucket } from "./bucket.ts";
import { type Budget, deletePrefix, holdPending, LATE_WRITE_WINDOW_MS, type PurgeDeps, pendingHold } from "./purge.ts";
import { ERASED, eraseAgain, mayDelete } from "./restore-guard.ts";
import { libDbOf, marks } from "./store.ts";

const MARKS_PER_STATEMENT = 90;

export interface AccountPurgeDeps extends PurgeDeps {
  /** The user's live screens end (P1's Screen end, through the user object). */
  endScreens(userId: string): Promise<void>;
  /** U's abort of every open upload. True when one was claimed within 120 s: stop, the next run continues. */
  abortUploads(userId: string): Promise<boolean>;
  /** The user object's `purge()`: its storage goes. */
  eraseObject(userId: string): Promise<void>;
  /** The "account deleted" mail to the address the purge just removed. Best effort: the account is already gone. */
  farewell(emailNorm: string, at: number): Promise<void>;
}

export type AccountPurge = "purged" | "more" | "skipped";

const prefixOf = (userId: string) => `u/${userId}/`;
const tombstone = (userId: string) => `${ERASED}${userId}`;

/**
 * A requested deletion stands on its own; one from inactivity stands only while the user is still unseen since the warning
 * (last use before it), so a returning member is never purged even if the page that clears the mark never ran.
 */
const DELETION_STANDS_SQL =
  "(status = 'deleting' OR (inactive_warned_at IS NOT NULL AND last_seen_at < inactive_warned_at))";

/**
 * Purges one user. `skipped` is a user the claim refused (not due, suspended, or with a hold whose copy is pending), or anyone after a database restore. `more` ran out of
 * budget, could not close the public page or met an upload still settling; the row stays `purging` and the next run
 * continues.
 */
export async function purgeUser(
  env: { DB: unknown; LIBRARY: unknown },
  userId: string,
  budget: Budget,
  deps: AccountPurgeDeps,
): Promise<AccountPurge> {
  if (!(await mayDelete(env))) return "skipped";
  const db = libDbOf(env.DB);
  const bucket = bucketOf(env.LIBRARY);
  const now = deps.now();
  // Step 0: the claim. From here no sign-in, restore or reserve can succeed; a row already purging continues.
  await db
    .prepare(
      `UPDATE app_user SET status = 'purging' WHERE id = ?1 AND delete_after <= ?2 AND status IN ('active', 'deleting')
         AND ${DELETION_STANDS_SQL} AND suspended_at IS NULL AND NOT EXISTS (SELECT 1 FROM hold WHERE owner_user_id = ?1 AND ${pendingHold(2)})`,
    )
    .bind(userId, now)
    .run();
  const row = await db.prepare("SELECT status FROM app_user WHERE id = ?1").bind(userId).first<{ status: string }>();
  if (row?.status !== "purging") return "skipped";

  // First the public page: its manifests say gone and its copies are deleted before anything private goes, on every run,
  // since a row can also be `purging` by a restore or the tool.
  if (!(await judgePublic(env, userId))) return "more";

  // Step 1: screens end, then every session goes.
  await deps.endScreens(userId);
  await db.prepare("DELETE FROM phone_session WHERE user_id = ?1").bind(userId).run();

  // Step 2: open uploads. One claimed within 120 s settles on its own and refuses a purging owner.
  if (await deps.abortUploads(userId)) return "more";

  // Step 3: conversions still queued or running for this user's files stop before their prefix is emptied.
  const running = await db
    .prepare(
      `SELECT f.id FROM library_file f JOIN derived d ON d.file_id = f.id AND d.version = f.version
       WHERE f.user_id = ?1 AND ${liveWhere("d.")}`,
    )
    .bind(userId)
    .all<{ id: string }>();
  for (const f of running.results) await deps.cancelConversion(f.id);

  // Step 4: bytes, then derived rows, then the user object. A hold placed after the claim waits for its copy first.
  if (await holdPending(env, "owner", userId, now)) return "more";
  if (await deletePrefix(bucket, prefixOf(userId), budget)) return "more";
  await db.batch(
    ["derived", "hash_job"].map((table) =>
      db.prepare(`DELETE FROM ${table} WHERE file_id IN (SELECT id FROM library_file WHERE user_id = ?1)`).bind(userId),
    ),
  );
  await deps.eraseObject(userId);

  // Step 5: the member leaves the session records (file names and user link) while the sessions can still be found
  // through the user id; a repeat finds none.
  await new D1AuditLog(dbOf(env.DB)).anonymizeUser(userId);
  // A tombstone marked `gone` is of a purge that finished: a restore brought the account back, and it had its farewell.
  const again = (await readMark(bucket, tombstone(userId)))?.gone === true;
  const mark: Tombstone = { purgedAt: now, resweepAfter: now + LATE_WRITE_WINDOW_MS };
  // Read before the tombstone: without the key a name cannot stay taken, and the account waits.
  const names = await namesToErase(env, userId);
  if (!names) return "more";
  // Read while its files and page can still be found through it.
  const withheld = await isWithheld(dbOf(env.DB), userId);
  // Then the tombstone first (a repeat rewrites it), then invite and waitlist rows by address and the user row.
  // The user row's delete returns the address, the one place the farewell can still find it: only the run whose delete
  // removed the row gets it, so overlapping runs mail once.
  await bucket.put(tombstone(userId), JSON.stringify(mark));
  const gone = await db.batch([
    ...eraseRows(db, userId, names, now),
    db
      .prepare(
        "DELETE FROM invite WHERE email_norm = (SELECT email_norm FROM app_user WHERE id = ?1 AND status = 'purging')",
      )
      .bind(userId),
    db
      .prepare(
        "DELETE FROM waitlist WHERE email_norm = (SELECT email_norm FROM app_user WHERE id = ?1 AND status = 'purging')",
      )
      .bind(userId),
    db.prepare("DELETE FROM app_user WHERE id = ?1 AND status = 'purging' RETURNING email_norm").bind(userId),
  ]);
  const went = gone.at(-1)?.results?.[0] as { email_norm: string | null } | undefined;
  // Best effort: without it a restored account only gets a second farewell.
  if (went) await bucket.put(tombstone(userId), JSON.stringify({ ...mark, gone: true })).catch(() => {});
  const address = went?.email_norm;
  if (address && !again && !withheld) await deps.farewell(address, now).catch(() => {});
  return "purged";
}

/** Users due now: rows already `purging` first, since they were claimed and must finish. */
export async function dueUsers(env: { DB: unknown }, now: number, limit: number): Promise<string[]> {
  const { results } = await dbOf(env.DB)
    .prepare(
      `SELECT id FROM app_user WHERE status = 'purging'
         OR (delete_after IS NOT NULL AND delete_after <= ?1 AND status IN ('active', 'deleting') AND ${DELETION_STANDS_SQL}
             AND suspended_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM hold WHERE owner_user_id = app_user.id AND ${pendingHold(1)}))
       ORDER BY status = 'purging' DESC, delete_after LIMIT ?2`,
    )
    .bind(now, limit)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

interface Tombstone {
  purgedAt: number;
  resweepAfter: number;
  /** The user row went. Absent: the purge stopped before that, or the mark is older than this field. */
  gone?: true;
  /** The second prefix delete is done. */
  swept?: true;
}

/** One day past the 30 the database can be put back by. */
const MARK_KEPT_MS = 31 * DAY_MS;

async function readMark(bucket: LibraryBucket, key: string): Promise<Tombstone | null> {
  const body = await bucket.get(key);
  return body ? (JSON.parse(await body.text()) as Tombstone) : null;
}

/** A background scan resumes where it stopped: its list cursor lives in `setting`, and none means start over. */
const RESWEEP_CURSOR = "library_resweep_cursor";
const ORPHAN_CURSOR = "library_orphan_cursor";
const TOMBSTONES_PER_RUN = 100;
/** One round pays for this many tombstone reads, so the reads count against the run's budget like the deletes do. */
const READS_PER_ROUND = 25;

async function readCursor(db: Db, key: string): Promise<string | undefined> {
  const row = await db.prepare("SELECT value FROM setting WHERE key = ?1").bind(key).first<{ value: string }>();
  return row?.value;
}

async function writeCursor(db: Db, key: string, cursor: string | undefined, now: number): Promise<void> {
  if (cursor === undefined) {
    await db.prepare("DELETE FROM setting WHERE key = ?1").bind(key).run();
    return;
  }
  await db
    .prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES (?1, ?2, ?3)")
    .bind(key, cursor, now)
    .run();
}

/**
 * Deletes `u/<uid>/` once more for each tombstone past its resweep time, catching a put that was awaiting at purge time,
 * and deletes the tombstone 31 days after its purge. A user row that has a tombstone was brought back by a restore (ids
 * are random and never used again): it goes back to `purging`. A run reads one page of tombstones from where the last
 * stopped.
 */
export async function resweepTombstones(
  env: { DB: unknown; LIBRARY: unknown },
  budget: Budget,
  now: number,
): Promise<{ swept: number; more: boolean }> {
  if (!(await mayDelete(env))) return { swept: 0, more: false };
  const db = dbOf(env.DB);
  const bucket = bucketOf(env.LIBRARY);
  const cursor = await readCursor(db, RESWEEP_CURSOR);
  const page = await bucket.list({
    prefix: ERASED,
    limit: TOMBSTONES_PER_RUN,
    ...(cursor ? { cursor } : {}),
  });
  budget.rounds -= Math.ceil(page.objects.length / READS_PER_ROUND);
  const uids = page.objects.map(({ key }) => key.slice(ERASED.length));
  await eraseAgain(db, uids);
  let swept = 0;
  for (const uid of uids) {
    const mark = await readMark(bucket, tombstone(uid));
    if (!mark || mark.resweepAfter > now) continue;
    if (!mark.swept) {
      if (await deletePrefix(bucket, prefixOf(uid), budget)) return { swept, more: true };
      swept++;
    }
    if (mark.purgedAt + MARK_KEPT_MS <= now) await bucket.delete(tombstone(uid));
    else if (!mark.swept) await bucket.put(tombstone(uid), JSON.stringify({ ...mark, swept: true }));
  }
  await writeCursor(db, RESWEEP_CURSOR, page.truncated ? page.cursor : undefined, now);
  return { swept, more: page.truncated };
}

/**
 * Prefixes under `u/` whose owner row is gone. With a tombstone it is a write that landed after the purge: emptied like
 * step 4. Without one nobody asked for the deletion (the owner joined after a point the database was put back to), so it
 * stays and is reported, for a person to put the rows back or delete it. A run reads one page of prefixes from where the
 * last stopped.
 */
export async function sweepOrphans(
  env: { DB: unknown; LIBRARY: unknown },
  budget: Budget,
  now: number,
): Promise<{ orphans: number; leftovers: string[]; more: boolean }> {
  if (!(await mayDelete(env))) return { orphans: 0, leftovers: [], more: false };
  const db: Db = dbOf(env.DB);
  const bucket = bucketOf(env.LIBRARY);
  const cursor = await readCursor(db, ORPHAN_CURSOR);
  const page = await bucket.list({
    prefix: "u/",
    delimiter: "/",
    limit: 1000,
    ...(cursor ? { cursor } : {}),
  });
  const uids = page.delimitedPrefixes.map((p) => p.slice("u/".length, -1));
  const leftovers: string[] = [];
  let orphans = 0;
  for (let i = 0; i < uids.length; i += MARKS_PER_STATEMENT) {
    const part = uids.slice(i, i + MARKS_PER_STATEMENT);
    const { results } = await db
      .prepare(`SELECT id FROM app_user WHERE id IN (${marks(1, part.length)})`)
      .bind(...part)
      .all<{ id: string }>();
    const live = new Set(results.map((r) => r.id));
    for (const uid of part.filter((u) => !live.has(u))) {
      if ((await bucket.head(tombstone(uid))) === null) {
        leftovers.push(uid);
        continue;
      }
      if (await deletePrefix(bucket, prefixOf(uid), budget)) return { orphans, leftovers, more: true };
      orphans++;
    }
  }
  await writeCursor(db, ORPHAN_CURSOR, page.truncated ? page.cursor : undefined, now);
  return { orphans, leftovers, more: page.truncated };
}
