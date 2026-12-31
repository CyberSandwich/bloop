// The library's clocks, run from the cron (seam: library): due trash, account deletion, the second prefix
// delete, the inactivity warning, orphaned prefixes and released holds. Each job has its own allotment of R2 rounds
// and rows, so one backlog never starves the rest; a job that finds more says so and the next tick continues.

import { DAY_MS } from "../../../public/js/shared/units.js";
import { dbOf, type Statement } from "../auth/db.ts";
import { type AccountPurgeDeps, dueUsers, purgeUser, resweepTombstones, sweepOrphans } from "./account-purge.ts";
import { type FailedCopy, releaseHolds, settleHolds } from "./hold.ts";
import { purgeDueFiles } from "./purge.ts";
import { mayDelete } from "./restore-guard.ts";
import { type LibDb, marks } from "./store.ts";

const ROUNDS_PER_JOB = 20;
const USERS_PER_RUN = 5;
const WARNINGS_PER_RUN = 50;
const EMAILS_PER_QUERY = 90;
const LEFTOVERS_NAMED = 20;
/** A failed warning waits a day, doubling, a month at most: an address that starts taking mail is still warned. */
const MAX_WARN_BACKOFF_MS = 30 * DAY_MS;

export interface RetentionDeps extends AccountPurgeDeps {
  /**
   * The inactivity email, naming the day the account goes. True only when it was sent: nobody is deleted for
   * inactivity without a sent warning, so a failed send changes nothing and the next run tries again.
   */
  warn(user: { id: string; emailNorm: string; deleteAfter: number }): Promise<boolean>;
  /** Tells the admins of a copy that failed; never throws. */
  copyFailing(copy: FailedCopy): Promise<void>;
  /** While the preview lockout is set, the only members who could have signed in; null when there is no lockout. */
  lockoutMembers: readonly string[] | null;
}

export interface RetentionReport {
  trashPurged: number;
  accountsPurged: number;
  accountsPending: number;
  resweeps: number;
  warned: number;
  orphans: number;
  /** Folders with no owner and no tombstone, which nothing deletes: their number, and the ids of the first few. */
  leftovers: number;
  leftoverIds: string[];
  holdsReleased: number;
  holdsSettled: number;
  more: boolean;
}

/** `daily` adds the scans that need no more than a day's cadence: the warning and the orphan prefixes. */
export async function runLibraryRetention(
  env: { DB: unknown; LIBRARY: unknown; GUEST_FILES: unknown },
  config: { inactiveDays: number; inactiveGraceDays: number },
  deps: RetentionDeps,
  options: { daily: boolean },
): Promise<RetentionReport> {
  const now = deps.now();
  const budget = () => ({ rounds: ROUNDS_PER_JOB });
  // Pending holds settle first: a file's purge and an owner's deletion wait on them.
  const settledHolds = await settleHolds(env, now, deps.copyFailing);
  const files = await purgeDueFiles(env, { budget: budget() }, deps);

  // Before the accounts: it hands an account a restore brought back to them.
  const swept = await resweepTombstones(env, budget(), now);

  let accountsPurged = 0;
  let accountsPending = 0;
  const users = await dueUsers(env, now, USERS_PER_RUN);
  for (const id of users) {
    const outcome = await purgeUser(env, id, budget(), deps);
    if (outcome === "purged") accountsPurged++;
    if (outcome === "more") accountsPending++;
  }

  const holds = await releaseHolds(env, now);
  let warned = 0;
  let orphans = 0;
  let leftovers: string[] = [];
  let orphansMore = false;
  if (options.daily) {
    // Rows from before a restore do not know who came back since.
    if (await mayDelete(env)) warned = await warnInactive(env, config, deps, now);
    const found = await sweepOrphans(env, budget(), now);
    orphans = found.orphans;
    leftovers = found.leftovers;
    orphansMore = found.more;
  }
  return {
    trashPurged: files.purged,
    accountsPurged,
    accountsPending,
    resweeps: swept.swept,
    warned,
    orphans,
    leftovers: leftovers.length,
    leftoverIds: leftovers.slice(0, LEFTOVERS_NAMED),
    holdsReleased: holds.released,
    holdsSettled: settledHolds.settled,
    more:
      settledHolds.more ||
      files.more ||
      users.length === USERS_PER_RUN ||
      accountsPending > 0 ||
      swept.more ||
      holds.more ||
      orphansMore,
  };
}

/**
 * Email members unused for `inactiveDays` get the warning, and only after it was sent does one guarded update set the
 * mark and the deletion time, so a sign-in in between wins. Each try is claimed for a day before the mail goes, so runs
 * that overlap, or a mark that cannot be written, never mail a member twice in a day; without the mark no deletion time
 * is set, and the next warning names a later one. In the preview lockout only the members who could have signed in are
 * considered, chosen in the query so the rest can never fill the page.
 */
async function warnInactive(
  env: { DB: unknown },
  config: { inactiveDays: number; inactiveGraceDays: number },
  deps: Pick<RetentionDeps, "warn" | "lockoutMembers">,
  now: number,
): Promise<number> {
  const db = dbOf(env.DB);
  const cutoff = now - config.inactiveDays * DAY_MS;
  const only = deps.lockoutMembers;
  if (only !== null && only.length === 0) return 0;
  // D1 allows 100 bound values a statement, so a long address list is asked in groups.
  const groups: (readonly string[] | null)[] = [];
  if (only === null) groups.push(null);
  else for (let i = 0; i < only.length; i += EMAILS_PER_QUERY) groups.push(only.slice(i, i + EMAILS_PER_QUERY));
  const results: { id: string; email_norm: string; warn_attempts: number }[] = [];
  for (const group of groups) {
    const { results: found } = await db
      .prepare(
        `SELECT id, email_norm, warn_attempts FROM app_user
         WHERE email_norm IS NOT NULL AND tid = 'email' AND status = 'active' AND suspended_at IS NULL
           AND inactive_warned_at IS NULL AND last_seen_at < ?1 AND warn_next_at <= ?3
           ${group === null ? "" : `AND email_norm IN (${marks(4, group.length)})`}
         ORDER BY last_seen_at LIMIT ?2`,
      )
      .bind(cutoff, WARNINGS_PER_RUN - results.length, now, ...(group ?? []))
      .all<{ id: string; email_norm: string; warn_attempts: number }>();
    results.push(...found);
    if (results.length >= WARNINGS_PER_RUN) break;
  }
  let warned = 0;
  let unsent = 0;
  for (const user of results) {
    const claimed = await db
      .prepare(
        `UPDATE app_user SET warn_next_at = ?2
         WHERE id = ?1 AND status = 'active' AND inactive_warned_at IS NULL AND last_seen_at < ?3 AND warn_next_at <= ?4`,
      )
      .bind(user.id, now + DAY_MS, cutoff, now)
      .run();
    if (claimed.meta.changes === 0) continue;
    const deleteAfter = now + config.inactiveGraceDays * DAY_MS;
    if (!(await deps.warn({ id: user.id, emailNorm: user.email_norm, deleteAfter }))) {
      unsent++;
      await db
        .prepare("UPDATE app_user SET warn_attempts = ?2, warn_next_at = ?3 WHERE id = ?1")
        .bind(user.id, user.warn_attempts + 1, now + Math.min(DAY_MS * 2 ** user.warn_attempts, MAX_WARN_BACKOFF_MS))
        .run();
      continue;
    }
    const marked = await db
      .prepare(
        `UPDATE app_user SET inactive_warned_at = ?2, delete_after = ?3
         WHERE id = ?1 AND status = 'active' AND inactive_warned_at IS NULL AND last_seen_at < ?4`,
      )
      .bind(user.id, now, deleteAfter, cutoff)
      .run();
    warned += marked.meta.changes;
  }
  // An address that takes no mail (suppressed, say) is tried again after a growing wait; the log carries the count, never the address.
  if (unsent > 0) console.log(JSON.stringify({ evt: "retention.warn_unsent", unsent }));
  return warned;
}

/**
 * Unsuspending gives back the time spent suspended: every clock of the user moves later by it (moderation: suspension
 * pauses trash, inactivity and requested deletion). The statements join the caller's unsuspend batch, which clears
 * `suspended_at`; `last_seen_at` never passes `now`. A file already due when the suspension began (Delete Now) keeps its
 * time: shifting it would reopen its restore.
 */
export function resumeClocks(db: LibDb, userId: string, now: number): Statement[] {
  // The pause is read from the row itself and only while it is still suspended, so a retried or concurrent unsuspend
  // shifts the clocks once. These statements must run before the one that clears `suspended_at`.
  const paused = "MAX(?2 - suspended_at, 0)";
  return [
    db
      .prepare(
        `UPDATE library_file SET purge_after = purge_after + (SELECT ${paused} FROM app_user WHERE id = ?1)
         WHERE user_id = ?1 AND purge_after IS NOT NULL AND status != 'purged'
           AND purge_after > (SELECT suspended_at FROM app_user WHERE id = ?1)`,
      )
      .bind(userId, now),
    ...(["library_folder", "library_link"] as const).map((table) =>
      db
        .prepare(
          `UPDATE ${table} SET purge_after = purge_after + (SELECT ${paused} FROM app_user WHERE id = ?1)
           WHERE user_id = ?1 AND purge_after IS NOT NULL
             AND purge_after > (SELECT suspended_at FROM app_user WHERE id = ?1)`,
        )
        .bind(userId, now),
    ),
    db
      .prepare(
        `UPDATE app_user SET delete_after = CASE WHEN delete_after IS NULL THEN NULL ELSE delete_after + ${paused} END,
           inactive_warned_at = CASE WHEN inactive_warned_at IS NULL THEN NULL ELSE inactive_warned_at + ${paused} END,
           last_seen_at = MIN(last_seen_at + ${paused}, ?2)
         WHERE id = ?1 AND suspended_at IS NOT NULL`,
      )
      .bind(userId, now),
  ];
}
