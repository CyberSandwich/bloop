// The switch `public` at `owner`: pages for the admins' accounts alone. Who that is comes from ADMIN_EMAILS at each read, as
// for an admin's session (auth/member.ts), so nothing stored grants it and nothing a member sends changes it.
import { atItem, atPage, decode, itemKey, pageKey } from "../../shared/public/manifest.ts";
import type { Db } from "../auth/db.ts";
import { type PublicSetup, project } from "./project.ts";
import { allowed } from "./rule.ts";

/** The admins' accounts, as a session of theirs would be let in: an email account that is active. */
export async function adminIds(db: Db, adminEmails: ReadonlySet<string>): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT id FROM app_user WHERE tid = 'email' AND status = 'active' AND suspended_at IS NULL
         AND email_norm IN (SELECT value FROM json_each(?1))`,
    )
    .bind(JSON.stringify([...adminEmails]))
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

/** Whether visitors could still open anything of the account: read from the bucket, which is what they get. */
async function isOpen(s: PublicSetup, userId: string): Promise<boolean> {
  const list = async (sql: string) => (await s.db.prepare(sql).bind(userId).all<{ is: string }>()).results;
  const names = await list('SELECT name AS "is" FROM public_name WHERE user_id = ?1');
  const slugs = await list('SELECT slug AS "is" FROM public_item WHERE user_id = ?1');
  for (const { is } of names) {
    const page = decode(atPage, await (await s.pages.get(pageKey(is)))?.text());
    if (page && page.is !== "gone") return true;
  }
  for (const { is } of slugs) {
    const item = decode(atItem, await (await s.pages.get(itemKey(is)))?.text());
    if (item && item.is !== "gone") return true;
  }
  return false;
}

/**
 * Closes what is open of everybody `s.only` leaves out. False while something of theirs still is: then visitors must be
 * told `off`, since the public Worker knows no accounts. True at once with no such account, or with everybody let in.
 * A page that is behind is written though nothing of it is open: a run from before the switch may still hold what it read,
 * and its write is refused only once there is a newer one (project.ts).
 */
export async function closeOthers(s: PublicSetup): Promise<boolean> {
  if (s.only === null) return true;
  const { results } = await s.db
    .prepare(
      `SELECT p.user_id, p.rev > p.projected_rev AS behind FROM public_page p WHERE NOT ${allowed(s, "p.user_id")}`,
    )
    .all<{ user_id: string; behind: number }>();
  let closed = true;
  for (const { user_id, behind } of results) {
    if (behind === 0 && !(await isOpen(s, user_id))) continue;
    await project(s, user_id);
    if (await isOpen(s, user_id)) closed = false;
  }
  return closed;
}
