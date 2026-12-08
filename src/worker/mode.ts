// The launch mode: preview shows today's product and open adds the account-era surfaces. The mode and the
// optional preview lockout are two settings rows, changed only from /admin. The view fails closed: a missing row or an
// unknown value is preview, and a failed read is preview with the lockout (settings.ts RESTRICTIVE).

import type { LaunchMode } from "../shared/protocol.ts";
import type { Db } from "./auth/db.ts";
import type { AccountConfig } from "./config.ts";
import { readSettings, type Settings } from "./settings.ts";

export interface LaunchState {
  mode: LaunchMode;
  /** Set only while the mode is preview: accounts outside ADMIN_EMAILS plus TEST_EMAILS are refused. */
  lockout: boolean;
}

/** Anything but the exact open value is preview, and the lockout counts only in preview. */
function launchOf(settings: Settings): LaunchState {
  if (settings.launch_mode === "open") return { mode: "open", lockout: false };
  return { mode: "preview", lockout: settings.preview_lockout === "1" };
}

/** The mode for this request; `fresh` for a step that creates state. */
export async function launchState(env: { DB: unknown }, options: { fresh?: boolean } = {}): Promise<LaunchState> {
  return launchOf(await readSettings(env, options));
}

/**
 * Whether the lockout lets this identity act. `emailNorm` is null for an Entra user, who is never a member of the
 * invite-only product. Without the lockout every member passes.
 */
export function admitted(
  state: LaunchState,
  account: Pick<AccountConfig, "adminEmails" | "testEmails">,
  emailNorm: string | null,
): boolean {
  if (emailNorm === null) return false;
  if (!state.lockout) return true;
  return account.adminEmails.has(emailNorm) || account.testEmails.has(emailNorm);
}

/** Whether this account's address is in ADMIN_EMAILS: the same rule as a member's `admin`, read from the row. */
export async function isAdminUser(
  db: Db,
  account: Pick<AccountConfig, "adminEmails">,
  userId: string,
): Promise<boolean> {
  const row = await db
    .prepare("SELECT email_norm FROM app_user WHERE id = ?")
    .bind(userId)
    .first<{ email_norm: string | null }>();
  return row?.email_norm != null && account.adminEmails.has(row.email_norm);
}
