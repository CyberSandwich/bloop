// The cron jobs by trigger. A stream adds its job to one list; every trigger in CRON must have a list.

import { dbOf } from "./auth/db.ts";
import { cronNotify } from "./auth/email.ts";
import type { Config } from "./config.ts";
import { convertDepsFor } from "./convert/deps.ts";
import { sweepConversions } from "./convert/sweep.ts";
import { CRON, type CronJob, type CronTrigger } from "./cron.ts";
import type { Env } from "./env.ts";
import { copyDatabase } from "./library/db-copy.ts";
import { mayDelete, tickGuard } from "./library/restore-guard.ts";
import { runLibraryRetention } from "./library/retention.ts";
import { retentionDepsFor } from "./library/wiring.ts";
import { forgetOldScreens } from "./live-screens.ts";
import { tellUntoldReports } from "./moderation/untold.ts";
import { checkPublicFiles, tellOpened } from "./public/check-files.ts";
import { checkPublicLinks } from "./public/check-links.ts";
import { controlOf } from "./public/control.ts";
import { closeOthers } from "./public/only.ts";
import { sumOpens } from "./public/opens.ts";
import { type PublicSetup, settle } from "./public/project.ts";
import { keepStricter } from "./public/restored.ts";
import { openSetup } from "./public/site.ts";
import { comparePublic, sweepPublic } from "./public/sweep.ts";
import { closeStaleSessions, runRetention } from "./retention.ts";
import { sweepGuestFiles } from "./seams/guest-drop/select.ts";
import { runSpendBreaker, spendStub } from "./spend/guard.ts";
import { directoryStub, screenStub } from "./stubs.ts";
import { uploadDepsFor } from "./uploads/deps.ts";
import { reconcileQuotas, sweepUploads } from "./uploads/sweep.ts";
import { weeklyReport } from "./weekly.ts";

/**
 * The breaker's job. It needs no Config, so the same job runs when the config is invalid: `configProblems` (var
 * names) then makes it alert, and `cronNotify` mails the admins on both paths.
 */
export const spendBreakerJob = (configProblems?: readonly string[]): CronJob<Env, unknown> => ({
  name: "spend_breaker",
  run: async (env) => {
    const notify = cronNotify(env, (key) => spendStub(env).alertOnce(key));
    await runSpendBreaker(
      env,
      // The weekly mail that already leaves carries the fault lines, read only when it is sent.
      async (message, key) =>
        notify(
          message.kind === "digest"
            ? { ...message, text: [message.text, "", ...(await weeklyReport(dbOf(env.DB), Date.now()))].join("\n") }
            : message,
          key,
        ),
      configProblems,
    );
    return { more: false };
  },
});

/** The library's due work: trash, requested deletions and holds each hour, the inactivity and orphan scans each day. */
const libraryJob = (daily: boolean): CronJob<Env, Config> => ({
  name: daily ? "library_daily" : "library_due",
  run: async (env, config) => {
    const report = await runLibraryRetention(env, config.account, await retentionDepsFor(env, config), { daily });
    console.log(JSON.stringify({ evt: "library_retention", ...report }));
    return { more: report.more };
  },
});

/** A job of the public pages: while they are off it does nothing, and has not failed. */
const publicJob = (
  name: string,
  run: (setup: PublicSetup, env: Env, config: Config) => Promise<{ more: boolean }>,
): CronJob<Env, Config> => ({
  name,
  run: async (env, config) => {
    const setup = await openSetup(env);
    return setup ? run(setup, env, config) : { more: false };
  },
});

export const JOBS: Readonly<Record<CronTrigger, readonly CronJob<Env, Config>[]>> = {
  [CRON.fiveMinutes]: [
    {
      name: "restore_guard",
      run: async (env) => {
        await tickGuard(env, directoryStub(env), Date.now(), (hold) => keepStricter(env, hold));
        return { more: false };
      },
    },
    spendBreakerJob(),
    {
      name: "convert_sweep",
      run: async (env) => {
        // A run that loses its row deletes what it wrote, and after a restore that is a finished deck's slides.
        if (!(await mayDelete(env))) return { more: false };
        const swept = await sweepConversions(convertDepsFor(env));
        if (swept.lost + swept.expired + swept.rearmed + swept.retried > 0)
          console.log(JSON.stringify({ evt: "convert_sweep", ...swept }));
        return { more: false };
      },
    },
    // Ahead of the checks, which wait for services of others: what is to come down waits for none of them.
    publicJob("public_sweep", async (setup, env) => {
      // An account can stop being an admin's, and a restored database can hold another's page.
      if (!(await closeOthers(setup))) {
        console.error(JSON.stringify({ evt: "public_others_open" }));
        await controlOf(env.PUBLIC_PAGES)?.write({ state: "off" });
      }
      return { more: (await sweepPublic(setup)).more };
    }),
    publicJob("public_links", async (setup, env, config) => {
      for (const userId of await checkPublicLinks(env, config, setup)) await settle(setup, userId);
      return { more: false };
    }),
    publicJob("public_files", async (setup, env, config) => {
      for (const userId of await checkPublicFiles(env, config, setup)) await settle(setup, userId);
      await tellOpened(setup, env, config);
      return { more: false };
    }),
  ],
  [CRON.hourly]: [
    {
      name: "guest_files",
      run: async (env, config) => {
        const swept = await sweepGuestFiles(env, config);
        if (swept > 0) console.log(JSON.stringify({ evt: "hourly", swept }));
        return { more: false };
      },
    },
    {
      name: "uploads",
      run: async (env, config, allotment) => {
        const report = await sweepUploads(await uploadDepsFor(env, config), allotment);
        if (
          report.finished + report.released + report.deleted + report.rechecked + report.refused + report.converted >
          0
        ) {
          console.log(JSON.stringify({ evt: "hourly", uploads: report }));
        }
        return { more: report.more };
      },
    },
    {
      name: "stale_sessions",
      run: async (env, config) => {
        const closed = await closeStaleSessions(env, config, Date.now(), (ref, id) =>
          screenStub(env, ref).sessionRuns(id),
        );
        if (closed > 0) console.log(JSON.stringify({ evt: "hourly", closed }));
        return { more: false };
      },
    },
    libraryJob(false),
  ],
  [CRON.daily]: [
    {
      name: "quota_reconcile",
      run: async (env, _config, allotment) => {
        const { drifts, more } = await reconcileQuotas(dbOf(env.DB), allotment);
        if (drifts.length > 0) console.log(JSON.stringify({ evt: "quota_drift", drifts }));
        return { more };
      },
    },
    {
      name: "retention",
      run: async (env, config) => {
        console.log(
          JSON.stringify({
            evt: "retention",
            ...(await runRetention(env, config)),
          }),
        );
        return { more: false };
      },
    },
    libraryJob(true),
    {
      name: "old_screens",
      run: async (env, config, allotment) => {
        const { asked, failed } = await forgetOldScreens(env, config, Date.now(), allotment);
        if (failed > 0) console.error(JSON.stringify({ evt: "old_screens_failed", asked, failed }));
        return { more: false };
      },
    },
    publicJob("public_compare", async (setup) => {
      console.log(JSON.stringify({ evt: "public_compare", ...(await comparePublic(setup)) }));
      return { more: false };
    }),
    publicJob("public_opens", async (setup, env) => {
      const { CF_ANALYTICS_TOKEN: token, CF_ACCOUNT_ID: accountId } = env;
      if (!token || !accountId) throw new Error("no analytics token");
      await sumOpens(setup.db, { token, accountId, now: Date.now(), fetch: (...a) => fetch(...a) });
      return { more: false };
    }),
    {
      name: "untold_reports",
      run: async (env, config) => {
        await tellUntoldReports(env, config, Date.now());
        return { more: false };
      },
    },
    // Last: what the jobs above delete is in no new copy.
    {
      name: "db_copy",
      run: async (env) => {
        const { parts } = await copyDatabase({ db: env.DB, bucket: env.DB_COPY });
        console.log(JSON.stringify({ evt: "db_copy", parts }));
        return { more: false };
      },
    },
  ],
};
