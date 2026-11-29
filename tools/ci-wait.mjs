// Waits for every Actions run of a commit to finish. Run it as one background command so the harness wakes the agent:
//   node tools/ci-wait.mjs <sha>
// Polls the public API every 30 s (unauthenticated, so no token and no `gh`). Exit 0 when every run succeeded or was
// skipped, 1 on a failure (failed jobs and steps are named; read the log with the GitHub MCP get_job_logs), 2 when no
// run appeared in 3 minutes (a docs-only push is filtered out by ci.yml's paths).
// In the sandbox Node needs NODE_USE_ENV_PROXY=1.
const sha = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(sha ?? "")) {
  console.error("usage: node tools/ci-wait.mjs <sha>");
  process.exit(64);
}
const API = "https://api.github.com/repos/CyberSandwich/bloop/actions";
const POLL_MS = 30_000;
const NO_RUN_MS = 180_000;
/** @param {string} url @returns {Promise<any>} */
const get = async (url) => {
  const res = await fetch(url, {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
};
const secs = (/** @type {string} */ a, /** @type {string} */ b) => Math.round((Date.parse(b) - Date.parse(a)) / 1000);

const started = Date.now();
for (;;) {
  /** @type {any[]} */
  let runs = [];
  try {
    runs = (await get(`${API}/runs?head_sha=${sha}`)).workflow_runs;
  } catch (e) {
    console.error(`ci-wait: ${/** @type {Error} */ (e).message}; retrying`);
  }
  if (runs.length === 0 && Date.now() - started > NO_RUN_MS) {
    console.log(`ci-wait: no run for ${sha} after 3 minutes`);
    process.exit(2);
  }
  if (runs.length > 0 && runs.every((r) => r.status === "completed")) {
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
