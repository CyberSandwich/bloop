// Beta sign-up (seam: auth; AUTH-31): an address with no account becomes a member by the same emailed code as a sign-in.
// The `signup` switch opens it while the `email` switch is on, and open invites plus members never pass
// PREVIEW_INVITE_CAP, whatever the launch mode.
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { launchState } from "../mode.ts";
import { readSettings } from "../settings.ts";
import { effectiveAll } from "../spend/switches.ts";
import { dbOf } from "./db.ts";
import { type LiveInvite, liveInviteByEmail, usage } from "./invites.ts";
import { admits } from "./signin.ts";

/** What the sign-in page shows: open takes new members, full has no place left, off is invite-only. */
export type SignupState = "open" | "full" | "off";

/** `fresh` for the step that creates the member, so a switch turned off holds at once. A failed settings read is off. */
export async function signupState(env: Env, config: Config, options: { fresh?: boolean } = {}): Promise<SignupState> {
  const switches = effectiveAll(env as unknown as Record<string, unknown>, await readSettings(env, options));
  // A new address gets its code by mail only when `email` is fully on (admin_only skips it), so anything less is off.
  if (switches.signup !== "on" || switches.email !== "on" || (await launchState(env, options)).lockout) return "off";
  const { open, members } = await usage(dbOf(env.DB), Date.now());
  return open + members < config.account.previewInviteCap ? "open" : "full";
}

/** An address that may become a member: through its own live invite, which already holds a place, or a free place. */
export type SignupWho = { kind: "invite"; invite: LiveInvite } | { kind: "signup" } | { kind: "full" };

/** An account of any status, or a live revert link (AUTH-14): a new member at the old address would block the way back. */
export const TAKEN = `SELECT 1 AS hit FROM app_user WHERE email_norm = ?1
  UNION ALL SELECT 1 FROM email_code WHERE email_norm = ?1 AND purpose = 'email_revert' AND used_at IS NULL AND expires_at > ?2
    AND user_id IS NOT ?3`;

/** Null when sign-up is off, or the address is blocked or taken. Every address costs the same reads (AUTH-10). */
export async function signupWho(
  env: Env,
  config: Config,
  pepper: string,
  emailNorm: string,
  options: { fresh?: boolean } = {},
): Promise<SignupWho | null> {
  const state = await signupState(env, config, options);
  if (state === "off") return null;
  const [db, now] = [dbOf(env.DB), Date.now()];
  const [allowed, taken, invite] = await Promise.all([
    admits(env, config, pepper, emailNorm),
    db.prepare(TAKEN).bind(emailNorm, now, null).first(),
    liveInviteByEmail(db, emailNorm, now),
  ]);
  if (!allowed || taken) return null;
  if (invite) return { kind: "invite", invite };
  return { kind: state === "open" ? "signup" : "full" };
}
