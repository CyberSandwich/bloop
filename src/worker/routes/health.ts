// `GET /api/health`, for an outside monitor: ok only when the database and the Directory both answer, since no room can
// pair without them, the database was not put back to an earlier day (library/restore-guard.ts), no job is late or failed
// (cron.ts) and the mail service takes mail. A stranger learns up or down and nothing else; the part that failed is
// named in the log alone. `?of=rooms` leaves out the jobs and mail, without which rooms still work: whoever
// looks for an outage asks that (the uptime workflow, tools/live-check.mjs, tools/lockdown.mjs), the jobs workflow asks all.
import { HOUR_MS, secToMs } from "../../../public/js/shared/units.js";
import { dbOf } from "../auth/db.ts";
import { MAIL_RUN } from "../auth/email.ts";
import { CRON, jobProblem, type LastRun } from "../cron.ts";
import { JOBS } from "../cron-jobs.ts";
import type { Env } from "../env.ts";
import { fail, json } from "../http.ts";
import { guardState } from "../library/restore-guard.ts";
import { type Route, route } from "../router.ts";
import { directoryStub } from "../stubs.ts";
import { limited, withConfig } from "./common.ts";

/** One check per isolate in this long, whoever asks and however often: the answer costs two rows, one object and a call. */
const FRESH_MS = secToMs(20);
/** A part that hangs is down: a monitor gives up at about ten seconds. */
const GIVE_UP_MS = secToMs(3);
/** A refused mail counts this long when no other is sent: at night nobody asks for a code that would show it is over. */
const MAIL_FAILED_MS = HOUR_MS;

/** Whether rooms work, and whether the jobs and mail do too. */
interface Up {
  rooms: boolean;
  all: boolean;
}

let last: ({ at: number } & Up) | null = null;

async function answers(
  part: "database" | "directory" | "restore_guard" | "results",
  ask: () => Promise<unknown>,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("late")), GIVE_UP_MS);
  });
  try {
    await Promise.race([ask(), late]);
    return true;
  } catch {
    console.error(JSON.stringify({ evt: "health_failed", part }));
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Logs each job that is late or failed, and mail when the service refuses it; true when there is none. */
function runsAreGood(runs: Record<string, LastRun>, now: number): boolean {
  const bad: object[] = [];
  for (const trigger of Object.values(CRON))
    for (const { name } of JOBS[trigger]) {
      const why = runs[name] && jobProblem(trigger, runs[name], now);
      if (why) bad.push({ part: "job", job: name, why });
    }
  const refused = runs[MAIL_RUN]?.failed ?? null;
  if (refused !== null && now - refused < MAIL_FAILED_MS) bad.push({ part: "mail" });
  for (const fields of bad) console.error(JSON.stringify({ evt: "health_failed", ...fields }));
  return bad.length === 0;
}

async function check(env: Env): Promise<Up> {
  const names = Object.values(JOBS).flatMap((jobs) => jobs.map((job) => job.name));
  const parts = await Promise.all([
    // A real table, not `SELECT 1`: a database restored without its tables is down.
    answers("database", async () => dbOf(env.DB).prepare("SELECT key FROM setting LIMIT 1").first()),
    answers("directory", async () => directoryStub(env).alive()),
  ]);
  if (!parts.every(Boolean)) return { rooms: false, all: false };
  let good = false;
  const [rooms] = await Promise.all([
    answers("restore_guard", async () => {
      if ((await guardState(env, directoryStub(env))) === "held") throw new Error("held");
    }),
    answers("results", async () => {
      good = runsAreGood(await directoryStub(env).runs(names), Date.now());
    }),
  ]);
  return { rooms, all: rooms && good };
}

export const healthRoutes: readonly Route[] = [
  route(
    ["GET"],
    "/api/health",
    "api",
    withConfig(async (request, env, config) => {
      const tooMany = await limited(env, "RL_HEALTH", request, config);
      if (tooMany) return tooMany;
      const now = Date.now();
      let up: Up = last ?? { rooms: false, all: false };
      if (!last || now - last.at >= FRESH_MS) {
        // Whoever asks while this check runs gets the last answer: never a promise of another request's, which dies with it.
        if (last) last = { ...up, at: now };
        up = await check(env);
        last = { ...up, at: now };
      }
      const asked = new URL(request.url).searchParams.get("of") === "rooms" ? up.rooms : up.all;
      return asked ? json({ status: "ok" }) : fail("service_busy");
    }),
  ),
];
