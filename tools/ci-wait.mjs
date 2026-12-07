// Waits for every Actions run of a commit to finish. Run it as one background command so the harness wakes the agent:
//   node tools/ci-wait.mjs <sha>
// Polls the public API every 120 s (unauthenticated, so no token and no `gh`; its 60 an hour is shared by every waiter
// on the machine). Exit 0 when every run succeeded or was skipped, 1 on a failure (failed jobs and steps are named;
// read the log with the GitHub MCP get_job_logs), 2 when no run appeared in 6 minutes (a docs-only push is filtered out by ci.yml's paths).
// A run cancelled because a newer push to main superseded it is not red: the wait moves to main's newest push.
// Also 1 when the sha is not on origin/main (its push lost a race).
// In the sandbox Node needs NODE_USE_ENV_PROXY=1 (without it every fetch fails with ENOTFOUND), and api.github.com allowed.
// Exit 3 after 3 fetch errors in a row: the GitHub MCP actions_list (authenticated) reads the run instead.

import { onOriginMain } from "./landed.mjs";
import { fail, git, ROOT, repoSlug } from "./lib.mjs";

if (process.argv.includes("--help")) {
  console.log(`Landing a change:
  1. git fetch origin && git rebase origin/main
  2. npm run gate
  3. git push origin HEAD:main
  4. in the background, so it wakes you (never sleep): NODE_USE_ENV_PROXY=1 node tools/ci-wait.mjs <sha>
CI then deploys and live-checks. Exit 0: every run passed. 1: a run failed (read it with the GitHub MCP get_job_logs).
2: no run appeared, as for a docs-only push (read runs with the GitHub MCP actions_list).
3: 3 fetch errors in a row (read the runs with the GitHub MCP actions_list).
Run it with NODE_USE_ENV_PROXY=1 and api.github.com allowed; without them every fetch fails.`);
  process.exit(0);
}
let sha = process.argv[2] ?? "";
if (!/^[0-9a-f]{7,40}$/.test(sha)) {
  console.error("usage: node tools/ci-wait.mjs <sha> | --help");
  process.exit(64);
}
// The API's head_sha filter matches only a full sha: a short one silently lists no runs.
if (sha.length < 40) {
  const full = git(["rev-parse", `${sha}^{commit}`]);
  if (!full.ok) fail(full.err);
  sha = full.out;
}
// A push that lost a race never starts a run: fail now instead of waiting out the 6-minute no-run timeout.
if (!onOriginMain(sha, ROOT)) fail(`${sha} is not on origin/main; rebase, re-gate and push again`);
const API = `https://api.github.com/repos/${repoSlug()}/actions`;
const POLL_MS = 120_000;
const NO_RUN_MS = 360_000;
const RETRY_MS = 5_000;
const MAX_ERRORS = 3;
/** @param {string} url @returns {Promise<any>} */
const get = async (url) => {
  const res = await fetch(url, {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(20_000),
  });
  // Unauthenticated calls share 60 an hour per IP across every lane: on the limit, sleep until it resets.
  if ((res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000;
    console.error(`ci-wait: rate limited until ${new Date(reset).toISOString()}`);
    const wait = Math.max(reset - Date.now(), 0) + 1000;
    if (wait > 300_000)
      console.error("ci-wait: the GitHub MCP actions_list (authenticated) can read the run meanwhile");
    await new Promise((r) => setTimeout(r, wait));
    return get(url);
  }
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
};
const secs = (/** @type {string} */ a, /** @type {string} */ b) => Math.round((Date.parse(b) - Date.parse(a)) / 1000);

let started = Date.now();
let errors = 0;
for (;;) {
  /** @type {any[]} */
  let runs = [];
  let answered = false;
  try {
    // Push runs only: a dependabot run on the same sha starts later and would stretch the timing.
    runs = (await get(`${API}/runs?head_sha=${sha}&event=push`)).workflow_runs;
    answered = true;
    errors = 0;
  } catch (e) {
    const err = /** @type {Error & { cause?: { code?: string } }} */ (e);
    console.error(`ci-wait: ${err.message}${err.cause?.code ? ` (${err.cause.code})` : ""}`);
    if (++errors >= MAX_ERRORS) {
      console.error(
        `ci-wait: ${MAX_ERRORS} fetch errors in a row; run with NODE_USE_ENV_PROXY=1 and api.github.com allowed, or read the run with the GitHub MCP actions_list`,
      );
      process.exit(3);
    }
    await new Promise((r) => setTimeout(r, RETRY_MS));
    continue;
  }
  if (answered && runs.length === 0 && Date.now() - started > NO_RUN_MS) {
    console.log(`ci-wait: no run for ${sha} after 6 minutes`);
    process.exit(2);
  }
  if (runs.length > 0 && runs.every((r) => r.status === "completed")) {
    const bad = runs.filter((r) => !["success", "skipped", "neutral"].includes(r.conclusion));
    if (bad.length > 0 && bad.every((r) => r.conclusion === "cancelled")) {
      const tip = (await get(`${API}/runs?branch=main&event=push&per_page=1`)).workflow_runs[0]?.head_sha;
      if (tip && !tip.startsWith(sha)) {
        console.log(`ci-wait: ${sha} superseded by ${tip}; waiting on that`);
        sha = tip;
        started = Date.now();
        continue;
      }
    }
    let failed = false;
    for (const r of runs) {
      console.log(`${r.name}: ${r.conclusion} in ${secs(r.run_started_at, r.updated_at)}s ${r.html_url}`);
      if (!["success", "skipped", "neutral"].includes(r.conclusion)) {
        failed = true;
        for (const job of (await get(r.jobs_url)).jobs.filter((/** @type {any} */ j) => j.conclusion === "failure"))
          for (const step of job.steps.filter((/** @type {any} */ s) => s.conclusion === "failure"))
            console.log(`  failed: ${job.name} / ${step.name} (job ${job.id})`);
      }
    }
    const first = runs.map((r) => r.created_at).sort()[0];
    const last = runs
      .map((r) => r.updated_at)
      .sort()
      .at(-1);
    console.log(`ci-wait: push to done in ${secs(first, last)}s`);
    process.exit(failed ? 1 : 0);
  }
  await new Promise((r) => setTimeout(r, POLL_MS));
}
