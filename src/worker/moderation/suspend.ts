// Suspending an account, once for every admin action that does it (seam: moderation; OSA-05).
import { type BatchDb, dbOf } from "../auth/db.ts";
import { endSessions, screenDeps } from "../auth/screens.ts";
import type { Env } from "../env.ts";
import { judgePublic } from "../public/keep.ts";
import { type AdminLog, loggedBatch } from "./actions.ts";

/**
 * Suspends the account, closes its public page and ends its live screens and sockets; false when it was suspended
 * already. The sessions stay: suspension is reversible, and the member and phone checks refuse them meanwhile. The caller refuses an admin's account.
 * `committed` runs once the change stands and before the ends that can fail, since a second call would be refused.
 */
export async function suspendMember(
  env: Env,
  userId: string,
  log: Pick<AdminLog, "at" | "adminUserId" | "reason" | "reportId">,
  committed?: () => Promise<unknown>,
): Promise<boolean> {
  const db: BatchDb = dbOf(env.DB);
  const applied = await loggedBatch(
    db,
    {
      ...log,
      action: "member.suspend",
      targetKind: "user",
      targetId: userId,
      when: { sql: "EXISTS (SELECT 1 FROM app_user WHERE id = ? AND suspended_at IS NULL)", binds: [userId] },
    },
    [
      db
        .prepare("UPDATE app_user SET suspended_at = ?, suspended_reason = ? WHERE id = ? AND suspended_at IS NULL")
        .bind(log.at, log.reason, userId),
    ],
  );
  if (!applied) return false;
  // First, since it never throws; the ends below can.
  await judgePublic(env, userId);
  await committed?.();
  // The sessions stay (suspension is reversible; the member and phone checks refuse them), but live screens end now.
  await endSessions(screenDeps, env, userId);
  return true;
}
