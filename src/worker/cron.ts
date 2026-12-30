// The cron dispatcher. It stays free of worker imports so unit tests can load it; the jobs live in cron-jobs.ts. The
// dispatcher gives each job an allotment of rows or objects for the tick and records whether work is left, so a job
// pages its own backlog across ticks instead of running unbounded. One failing job never stops the others. Each job's
// result is noted, and `jobProblem` is the one rule for what the health answer (routes/health.ts) makes of it.
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../public/js/shared/units.js";

/** The `triggers.crons` entries of wrangler.jsonc. */
export const CRON = { fiveMinutes: "*/5 * * * *", hourly: "0 * * * *", daily: "30 3 * * *" } as const;

export type CronTrigger = (typeof CRON)[keyof typeof CRON];

/**
 * How long a trigger's jobs may go without a success: three missed runs of the five-minute one, one of the hourly one,
 * none of the daily one, each with time for the run itself. Cloudflare may miss runs for 15 minutes after a cron change,
 * and lets one run take 15 (Cron Triggers and Limits pages, read 2026-12-22).
 */
const LATE_MS: Readonly<Record<CronTrigger, number>> = {
  [CRON.fiveMinutes]: 20 * MINUTE_MS,
  [CRON.hourly]: 2 * HOUR_MS + 10 * MINUTE_MS,
  [CRON.daily]: 26 * HOUR_MS,
};

/**
 * The UTC hours whose hourly tick runs a daily job again when it failed or was missed (its result lost included): twice
 * soon after 03:30, twice later for a longer fault. Without it one bad moment at 03:30 lasts until the next day.
 */
const CATCH_UP_HOURS: readonly number[] = [4, 5, 9, 15];
/** A daily job without a success for this long was missed: 05:00 sees that, before LATE_MS does. */
const MISSED_MS = 25 * HOUR_MS;

/** When something last succeeded, and when it last failed if no success came after that. */
export interface LastRun {
  ok: number;
  failed: number | null;
}

/** Where results are kept, by name (do/directory.ts). */
export interface RunBook {
  noteRun(name: string, ok: boolean): Promise<void>;
  runs(names: readonly string[]): Promise<Record<string, LastRun>>;
}

/** An error's name only: its message can carry a path, a query or a user's text. */
export const errorName = (error: unknown): string => (error instanceof Error ? error.name : typeof error);

/**
 * A sweep's rows. It logs a bad row and goes on; when rows failed and none went well, the job itself has failed. A row
 * overdue by more than a day is stuck: it stays in the log, and failing again it no longer counts, or it would hold the
 * job failed for good and hide the next fault. It is never released or deleted for that: its key can be a live file's.
 * It was mailed by then.
 */
export class Tally {
  private went = 0;
  private failed = 0;

  ok(): void {
    this.went++;
  }

  /** Counts a failure of a row due at `due`; true when the row is stuck. */
  fail(due: number, now: number): boolean {
    const stuck = now - due > DAY_MS;
    if (!stuck) this.failed++;
    return stuck;
  }

  /** The sweep's last line. */
  end(): void {
    if (this.failed > 0 && this.went === 0)
      throw Object.assign(new Error("every row failed"), { name: "EveryRowFailed" });
  }
}

/** What is wrong with a job, if anything. A five-minute job that threw has its next run before anyone could act. */
export function jobProblem(trigger: CronTrigger, last: LastRun, now: number): "late" | "failed" | null {
  if (now - last.ok > LATE_MS[trigger]) return "late";
  return last.failed !== null && trigger !== CRON.fiveMinutes ? "failed" : null;
}

/** Rows or objects one job may touch in one tick. */
const ALLOTMENT = 500;

export interface CronJob<Env, Config> {
  name: string;
  /** Does at most `allotment` units of work and says whether more is left for the next tick. */
  run(env: Env, config: Config, allotment: number): Promise<{ more: boolean }>;
}

export type CronJobs<Env, Config> = Readonly<Record<string, readonly CronJob<Env, Config>[]>>;

/** Runs jobs in order and notes how each went. */
async function runJobs<Env, Config>(
  jobs: readonly CronJob<Env, Config>[],
  env: Env,
  config: Config,
  book: RunBook,
): Promise<void> {
  for (const job of jobs) {
    let ok = false;
    try {
      const { more } = await job.run(env, config, ALLOTMENT);
      ok = true;
      if (more) console.log(JSON.stringify({ evt: "cron_more", job: job.name }));
    } catch (e) {
      console.error(JSON.stringify({ evt: "cron_job_failed", job: job.name, error: errorName(e) }));
    }
    await book
      .noteRun(job.name, ok)
      .catch(() => console.error(JSON.stringify({ evt: "cron_note_failed", job: job.name })));
  }
}

/** The daily jobs that failed or were missed; none when the results cannot be read. */
async function toCatchUp<Env, Config>(daily: readonly CronJob<Env, Config>[], book: RunBook) {
  const last = await book.runs(daily.map((job) => job.name)).catch((): Record<string, LastRun> => ({}));
  return daily.filter(({ name }) => {
    const run = last[name];
    return run && (run.failed !== null || Date.now() - run.ok > MISSED_MS);
  });
}

/** What runs under an invalid config: the one config-free `job`, on the five-minute trigger and no other. */
export const invalidConfigJobs = <Env>(job: CronJob<Env, undefined>): CronJobs<Env, undefined> => ({
  [CRON.fiveMinutes]: [job],
});

/**
 * One tick for a parsed config. A valid config runs the trigger's jobs (an unknown trigger has none), and in a catch-up
 * hour the daily ones that need it; an invalid one runs only `whenInvalid`, the jobs that need no config (the spend
 * breaker), and none of the others.
 */
export async function runCronFor<Env, Config>(
  { cron, scheduledTime }: { cron: string; scheduledTime: number },
  env: Env,
  config: { ok: true; config: Config } | { ok: false; problems: string[] },
  jobs: CronJobs<Env, Config>,
  whenInvalid: (problems: string[]) => CronJobs<Env, undefined>,
  book: RunBook,
): Promise<void> {
  if (!config.ok) return runJobs(whenInvalid(config.problems)[cron] ?? [], env, undefined, book);
  await runJobs(jobs[cron] ?? [], env, config.config, book);
  if (cron === CRON.hourly && CATCH_UP_HOURS.includes(new Date(scheduledTime).getUTCHours()))
    await runJobs(await toCatchUp(jobs[CRON.daily] ?? [], book), env, config.config, book);
}
