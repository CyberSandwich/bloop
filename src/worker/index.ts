import { configFor, problemVars } from "./config.ts";
import { errorName, invalidConfigJobs, runCronFor } from "./cron.ts";
import { JOBS, spendBreakerJob } from "./cron-jobs.ts";
import { Converter } from "./do/converter.ts";
import { Crowd } from "./do/crowd.ts";
import { Directory } from "./do/directory.ts";
import { Screen } from "./do/screen.ts";
import { UserLibrary } from "./do/user-library.ts";
import type { Env } from "./env.ts";
import { withFaults } from "./fault.ts";
import { type Policy, policyOf, withHeaders } from "./headers.ts";
import { fail } from "./http.ts";
import { offOrigin } from "./origin.ts";
import { servePage } from "./pages.ts";
import { publicSite } from "./public/site.ts";
import { countRefusal } from "./refusals.ts";
import { routes } from "./routes/all.ts";
import { logFetch } from "./routes/open.ts";
import { SpendGuard } from "./spend/guard.ts";
import { directoryStub } from "./stubs.ts";

/** Paths the routes own; everything else is a page. wrangler.jsonc `run_worker_first` sends every path to the Worker except the static trees, so the host check sees every page. */
const DYNAMIC = /^\/(api|f|b|p|x|auth|yt|j)\/|^\/fo\/ping$/;

/** The secret-token paths a file is served on: whatever throws there is the "cannot serve it now" answer. */
const FILE_PATHS = /^\/[fbp]\//;

/** Where a request is: its route's pattern, never the address, which can hold a token, an id or a file name. */
interface At {
  route: string;
}

/** The error's name and the route's pattern only. */
function logUnhandled(error: unknown, method: string, at: At): void {
  console.error(JSON.stringify({ evt: "unhandled", route: `${method} ${at.route}`, error: errorName(error) }));
}

/** Methods other than the route's own get 405 with Allow, as /f/ requires for PROPFIND and OPTIONS. */
async function dispatch(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  at: At,
): Promise<{ response: Response; policy: Policy }> {
  const url = new URL(request.url);
  if (!FILE_PATHS.test(url.pathname)) return matchRoute(request, env, ctx, url, at);
  // Anything that throws while a file is served is the existing "cannot serve it now" answer; a `/f/` fetch is logged either way.
  const out = await matchRoute(request, env, ctx, url, at).catch((error) => {
    logUnhandled(error, request.method, at);
    return { response: fail("upstream_failed"), policy: "api" as Policy };
  });
  if (url.pathname.startsWith("/f/")) logFetch(request, out.response);
  return out;
}

async function matchRoute(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
  at: At,
): Promise<{ response: Response; policy: Policy }> {
  let refused: { allow: Set<string>; policy: Policy } | null = null;
  for (const r of routes) {
    const match = r.pattern.exec(url);
    if (!match) continue;
    if (!r.methods.includes(request.method)) {
      // A path can have a route per method: keep looking, and answer 405 only if none takes this one.
      refused ??= { allow: new Set(), policy: r.policy };
      for (const method of r.methods) refused.allow.add(method);
      continue;
    }
    at.route = r.pattern.pathname;
    const response = await r.handler(request, env, match, ctx);
    return { response, policy: policyOf(response, r.policy) };
  }
  // The admin surface never confirms a path exists: a wrong method there gets the 404 an unknown path gets (ADR 0014).
  if (refused && !url.pathname.startsWith("/api/admin/")) {
    return {
      response: fail("method_not_allowed", { Allow: [...refused.allow].join(", ") }),
      policy: refused.policy,
    };
  }
  return { response: fail("not_found"), policy: "api" };
}

export default {
  async fetch(request, platformEnv, ctx): Promise<Response> {
    const away = offOrigin(request, platformEnv.PUBLIC_ORIGIN, platformEnv.FILE_ORIGIN);
    if (away) return away;
    const env = withFaults(platformEnv, request);
    const at: At = { route: "page" };
    try {
      if (!DYNAMIC.test(new URL(request.url).pathname))
        return await servePage(request, env, undefined, publicSite(env));
      const { response, policy } = await dispatch(request, env, ctx, at);
      // Health says `service_busy` for a part that is down, which is no limit.
      if (response.status >= 400 && at.route !== "/api/health")
        ctx.waitUntil(countRefusal(env, response).catch(() => console.error("refusal_count_failed")));
      // A WebSocket upgrade response must reach the runtime untouched.
      return response.status === 101 ? response : withHeaders(response, policy);
    } catch (error) {
      // A binding that throws is a 500 the client can read, never the platform's error page (section 13.7).
      logUnhandled(error, request.method, at);
      return withHeaders(fail("internal"), "api");
    }
  },

  // The jobs of each trigger are listed in cron-jobs.ts.
  async scheduled(controller, env) {
    const config = configFor(env);
    if (!config.ok) console.error(`config invalid: ${config.problems.join("; ")}`);
    // The breaker needs no config, so a bad var does not switch spend protection off; the other jobs do not run.
    await runCronFor(
      controller,
      env,
      config,
      JOBS,
      (problems) => invalidConfigJobs(spendBreakerJob(problemVars(problems))),
      directoryStub(env),
    );
  },
} satisfies ExportedHandler<Env>;

// Every class a binding or a migration names must be exported from here.
export { Converter, Crowd, Directory, Screen, SpendGuard, UserLibrary };
