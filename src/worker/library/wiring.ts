// The Worker-side dependencies the library jobs take as arguments, built from the environment. Kept apart so the modules
// tests import never reach the Durable Object stubs.
import { type Mailer, mailerFor, templateConfig } from "../auth/email.ts";
import { accountDeleted, copyFailed, inactivityWarning } from "../auth/templates.ts";
import type { Config } from "../config.ts";
import { cancelFile } from "../convert/cancel.ts";
import { convertDepsFor } from "../convert/deps.ts";
import type { Env } from "../env.ts";
import { endLiveScreens } from "../live-screens.ts";
import { launchState } from "../mode.ts";
import { spendStub } from "../spend/guard.ts";
import { userLibraryStub } from "../stubs.ts";
import { uploadDepsFor } from "../uploads/deps.ts";
import { abortAllFor } from "../uploads/pipeline.ts";
import type { FailedCopy } from "./hold.ts";
import type { PurgeDeps } from "./purge.ts";
import type { RetentionDeps } from "./retention.ts";

/** How long a deleted account's rows linger in D1 Time Travel; the farewell mail says so. */
const BACKUP_DAYS = 30;

export const purgeDepsFor = (env: Env): PurgeDeps => ({
  cancelConversion: (fileId) => cancelFile(convertDepsFor(env), fileId, "purge"),
  exporting: (userId) => userLibraryStub(env, userId).exportActive(),
  now: Date.now,
});

/**
 * One mail from a job with no request to answer: its send is awaited here, and the answer is whether it left. A mail the
 * `email` switch or the spend meter refused is false, as is a failed delivery.
 */
export async function sendNow(env: Env, config: Config, message: Parameters<Mailer>[0]): Promise<boolean> {
  const pending: Promise<unknown>[] = [];
  const mailer = await mailerFor(env, config, { waitUntil: (promise) => void pending.push(promise) });
  if (!(await mailer(message))) return false;
  return (await Promise.all(pending)).includes(true);
}

/**
 * A failed copy, mailed to the admins once a UTC day for each report, and once more if its original is gone. The day's
 * claim is given back when no mail left. It never throws: the alarm must not stop the copying.
 */
export async function copyFailing(env: Env, config: Config, copy: Omit<FailedCopy, "holdId"> & { holdId?: string }) {
  try {
    const key = `hold_copy:${copy.lost ? "lost:" : ""}${copy.reportId ?? copy.holdId}`;
    const claims = spendStub(env);
    if (!(await claims.alertOnce(key))) return;
    const email = copyFailed(copy, templateConfig(config));
    const sent = await Promise.all([...config.account.adminEmails].map((to) => sendNow(env, config, { to, ...email })));
    if (!sent.includes(true)) await claims.unalert(key);
  } catch {
    console.error(JSON.stringify({ evt: "copy_alarm_failed", reportId: copy.reportId }));
  }
}

/**
 * The cron's dependencies. `warn` answers true only for a mail that left, so no inactivity deletion can start without a
 * sent warning.
 */
export async function retentionDepsFor(env: Env, config: Config): Promise<RetentionDeps> {
  const state = await launchState(env);
  const everyone = [...config.account.adminEmails, ...config.account.testEmails];
  const tpl = templateConfig(config);
  return {
    ...purgeDepsFor(env),
    endScreens: (userId) => endLiveScreens(env, userId),
    abortUploads: async (userId) => abortAllFor(await uploadDepsFor(env, config), userId),
    eraseObject: (userId) => userLibraryStub(env, userId).purge(),
    warn: ({ emailNorm, deleteAfter }) =>
      sendNow(env, config, {
        to: emailNorm,
        ...inactivityWarning({ months: Math.round(config.account.inactiveDays / 30), deleteAfter }, tpl),
      }),
    farewell: async (emailNorm, at) => {
      await sendNow(env, config, { to: emailNorm, ...accountDeleted({ deletedAt: at, backupDays: BACKUP_DAYS }, tpl) });
    },
    copyFailing: (copy) => copyFailing(env, config, copy),
    lockoutMembers: state.lockout ? everyone : null,
  };
}
