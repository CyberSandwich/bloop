// The daily mail for open reports that no mail told the admins of (cron-jobs.ts): left out by the one-mail window or the
// allowance (routes/reports.ts), or refused, or not sent. It throws while it cannot tell them, so the job reads as failed
// and `/api/health` says so: the one warning that does not need the mail itself.

import { dbOf } from "../auth/db.ts";
import { mailAdmins, mailerFor, templateConfig } from "../auth/email.ts";
import { untoldReports } from "../auth/templates.ts";
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";

const UNTOLD = "status = 'open' AND mailed_at IS NULL";

export async function tellUntoldReports(env: Env, config: Config, now: number): Promise<void> {
  const db = dbOf(env.DB);
  const { results: untold } = await db
    .prepare(`SELECT id, category FROM report WHERE ${UNTOLD}`)
    .all<{ id: string; category: string }>();
  if (untold.length === 0) return;
  const childSafety = untold.filter((r) => r.category === "child_safety").length;
  const counts = { childSafety, other: untold.length - childSafety };
  const sending: Promise<unknown>[] = [];
  const mailer = await mailerFor(env, config, { waitUntil: (promise) => void sending.push(promise) });
  let told = false;
  await mailAdmins(mailer, config, untoldReports(counts, templateConfig(config)), async () => {
    told = true;
  });
  await Promise.all(sending);
  if (!told) throw Object.assign(new Error("reports untold"), { name: "ReportsUntold" });
  // The ones counted and no other: one that arrived meanwhile is for the next mail.
  await db
    .prepare("UPDATE report SET mailed_at = ?1 WHERE id IN (SELECT value FROM json_each(?2))")
    .bind(now, JSON.stringify(untold.map((r) => r.id)))
    .run();
}
