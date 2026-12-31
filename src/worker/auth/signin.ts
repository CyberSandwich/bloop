// Who may sign in, and the one place a sign-in becomes a session with its cookies (seam: auth). Every path (code,
// invite, passkey) rotates the presented session and sets the same cookies, so none can forget one.
import { NEXT_MAX } from "../../shared/contract/requests-signin.ts";
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { admitted, type LaunchState, launchState } from "../mode.ts";
import { isEmailBlocked } from "../moderation/blocks.ts";
import { newDeviceValue } from "./codes.ts";
import { readCookie, SESSION_COOKIE, signedInCookies } from "./cookies.ts";
import { type Db, dbOf, type Statement } from "./db.ts";
import { servicesFor } from "./services.ts";
import { deviceLabel, type SessionOptions } from "./sessions.ts";

// Written by tools/build-pages.mjs from content/terms.md: bump the version there, build, and commit. Keep it one line.
const TERMS_VERSION = { preview: "1.0", open: "2.2" };

/** Where a sign-in may send the browser; anything else goes to the library. */
const NEXT_PATHS: ReadonlySet<string> = new Set(["/library", "/settings", "/admin", "/a"]);
/** A library folder's address, `/library?f=<id>`: an id is `newRef`'s 22 base64url characters, and nothing follows. */
const LIBRARY_FOLDER = /^\/library\?f=[A-Za-z0-9_-]{22}$/;
/** What Save to Library on a public page asks for (page/save.js), which the library asks about before it saves. */
const LIBRARY_SAVE = /^\/library\?page=[a-z0-9-]{3,30}(?:&(?:save|folders)=(?:[A-Za-z0-9_-]|%2C)+){1,2}$/;
export const safeNext = (next: string | undefined): string =>
  next && next.length <= NEXT_MAX && (NEXT_PATHS.has(next) || LIBRARY_FOLDER.test(next) || LIBRARY_SAVE.test(next))
    ? next
    : "/library";

/** `deleting`: in the deletion grace. */
export type SignInWho = { kind: "member"; userId: string; epoch: number; deleting: boolean } | { kind: "bootstrap" };

/** `safeNext`, but a member in the deletion grace goes to /settings, the one page open to them: Cancel Deletion is there. */
export const nextFor = (who: { kind: string; deleting?: boolean }, next: string | undefined): string =>
  who.deleting ? "/settings" : safeNext(next);

/**
 * Who an address may sign in as by code, or null. A member is active (or in the deletion grace, which the deletion
 * mail promises can be cancelled by signing in), not suspended, not blocked and admitted by the launch mode. An
 * `ADMIN_EMAILS` address with no `app_user` row of any status is the bootstrap (AUTH-20): `emailNorm` is already
 * normalized, as the list is, so a look-alike never matches.
 */
export async function signInWho(
  env: Pick<Env, "DB">,
  config: Config,
  pepper: string,
  emailNorm: string,
  state: LaunchState,
): Promise<SignInWho | null> {
  const db = dbOf(env.DB);
  if (await isEmailBlocked(db, pepper, emailNorm)) return null;
  const row = await db
    .prepare("SELECT id, status, suspended_at, device_epoch FROM app_user WHERE email_norm = ?")
    .bind(emailNorm)
    .first<{ id: string; status: string; suspended_at: number | null; device_epoch: number }>();
  if (!row) return config.account.adminEmails.has(emailNorm) ? { kind: "bootstrap" } : null;
  const live = (row.status === "active" || row.status === "deleting") && row.suspended_at === null;
  return live && admitted(state, config.account, emailNorm)
    ? { kind: "member", userId: row.id, epoch: row.device_epoch, deleting: row.status === "deleting" }
    : null;
}

/** Whether this address may be a member now: not blocked, and admitted by the mode and the lockout (MODE-01). */
export async function admits(env: Env, config: Config, pepper: string, emailNorm: string): Promise<boolean> {
  const state = await launchState(env, { fresh: true });
  return admitted(state, config.account, emailNorm) && !(await isEmailBlocked(dbOf(env.DB), pepper, emailNorm));
}

/**
 * The insert of a first-time member. With `guard` (a WHERE condition and its binds) nothing is inserted when it is
 * false, and the session insert after it then fails its foreign key, so the whole batch throws and writes nothing.
 */
export function userInsert(
  db: Db,
  u: { id: string; email: string; emailNorm: string; now: number },
  guard?: { sql: string; params: unknown[] },
): Statement {
  const columns =
    "app_user (id, tid, oid, email, email_norm, created_at, last_seen_at, terms_accepted_at, terms_version)";
  // The version on the page the mode shows, read in the insert itself. As launchOf: only exactly 'open' is open.
  const version =
    "CASE WHEN EXISTS (SELECT 1 FROM setting WHERE key = 'launch_mode' AND value = 'open') THEN ? ELSE ? END";
  const values = [u.id, u.id, u.email, u.emailNorm, u.now, u.now, u.now, TERMS_VERSION.open, TERMS_VERSION.preview];
  return guard
    ? db
        .prepare(`INSERT INTO ${columns} SELECT ?, 'email', ?, ?, ?, ?, ?, ?, ${version} WHERE ${guard.sql}`)
        .bind(...values, ...guard.params)
    : db.prepare(`INSERT INTO ${columns} VALUES (?, 'email', ?, ?, ?, ?, ?, ?, ${version})`).bind(...values);
}

/**
 * The session of a sign-in and every cookie it sets: the presented session is replaced, a fresh known-device value is
 * minted at the member's epoch. `before` runs first in the session's batch (see `userInsert`); it throws when that
 * batch fails.
 */
export async function startSession(
  env: Env,
  config: Config,
  pepper: string,
  request: Request,
  who: { userId: string; epoch: number },
  method: SessionOptions["method"],
  before: Statement[] = [],
): Promise<string[]> {
  const session = await servicesFor(env, config).sessions.create(
    who.userId,
    readCookie(request, SESSION_COOKIE),
    { method, label: deviceLabel(request.headers.get("User-Agent")), reauthAt: Date.now() },
    before,
  );
  return signedInCookies(session, await newDeviceValue(pepper, who.userId, who.epoch));
}
