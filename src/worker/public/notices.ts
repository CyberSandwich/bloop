// Who is told what a check found: the owner of a listed link, and for everything about files the admins alone. It is an
// admin's decision that tells a file's owner (decide.ts), never the match itself.
import { dbOf } from "../auth/db.ts";
import { templateConfig } from "../auth/email.ts";
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { sendNow } from "../library/wiring.ts";
import type { Notice } from "./checks.ts";
import { checkFound, publicTakenDown } from "./mails.ts";

const LISTED = "This link is on a list of unsafe websites.";

/** Throws where a mail that is owed did not leave: it is then tried again at the next run. */
export async function tellOf(env: Env, config: Config, notice: Notice): Promise<void> {
  const words = templateConfig(config);
  if (notice.kind === "link_listed") {
    const item = await dbOf(env.DB)
      .prepare("SELECT i.title, u.email FROM public_item i JOIN app_user u ON u.id = i.user_id WHERE i.id = ?1")
      .bind(notice.itemId)
      .first<{ title: string; email: string | null }>();
    if (!item?.email) return;
    const mail = publicTakenDown({ what: "item", title: item.title, reason: LISTED }, words);
    if (!(await sendNow(env, config, { to: item.email, ...mail }))) throw new Error("the mail did not leave");
    return;
  }
  const mail = checkFound(notice, words);
  const sent = await Promise.all([...config.account.adminEmails].map((to) => sendNow(env, config, { to, ...mail })));
  if (!sent.includes(true)) throw new Error("the mail did not leave");
}
