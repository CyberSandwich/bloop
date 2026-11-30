// The one way an admin action reaches D1 (seam: moderation; OSA-05): the log row and the change are one batch, so an
// action never happens unlogged and a log never names an action that did not happen.
import type { BatchDb, Statement } from "../auth/db.ts";

export interface AdminLog {
  at: number;
  adminUserId: string;
  action: string;
  /** user | file | invite | waitlist | report | setting (migrations/0005). */
  targetKind: string;
  targetId: string;
  reason: string;
  reportId?: string;
  /**
   * The condition the change needs, as a SQL predicate (with its binds): the log row is inserted only where it holds,
   * and the writes carry the same predicate, so a refused change logs nothing. Absent: the change always applies.
   */
  when?: { sql: string; binds: readonly unknown[] };
}

/** True when the action was logged, and so applied; false when its condition no longer held and nothing was written. */
export async function loggedBatch(db: BatchDb, log: AdminLog, writes: readonly Statement[]): Promise<boolean> {
  const insert = db
    .prepare(
      `INSERT INTO admin_action (at, admin_user_id, action, target_kind, target_id, reason, report_id)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${log.when?.sql ?? "1"}`,
    )
    .bind(
      log.at,
      log.adminUserId,
      log.action,
      log.targetKind,
      log.targetId,
      log.reason,
      log.reportId ?? null,
      ...(log.when?.binds ?? []),
    );
  const [logged] = await db.batch([insert, ...writes]);
  return logged?.meta.changes === 1;
}
