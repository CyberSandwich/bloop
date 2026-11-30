// The repository settings this repo relies on, applied through the GitHub REST API (gh cannot reach the keychain from
// the agent sandbox, so this runs where a token is at hand):
//   GITHUB_TOKEN=<admin token> node tools/github-settings.mjs [--dry-run] [--allow-force-push]
// Merged head branches are deleted, and main refuses force-pushes and deletion, for admins too. No required reviews,
// status checks or merge queue: the gate and CI are the checks. --allow-force-push opens main for a history rewrite;
// the next plain run closes it again. --dry-run prints the requests and needs no token.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const API = "https://api.github.com";
const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const allowForcePush = args.has("--allow-force-push");

const cwd = fileURLToPath(new URL("../", import.meta.url));
const remote = spawnSync("git", ["remote", "get-url", "origin"], { cwd, encoding: "utf8" }).stdout.trim();
const slug = /github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/.exec(remote)?.[1];
if (!slug) {
  console.error(`github-settings: origin is not a GitHub repository: ${remote || "(none)"}`);
  process.exit(1);
}

const requests = [
  { method: "PATCH", path: `/repos/${slug}`, body: { delete_branch_on_merge: true } },
  {
    method: "PUT",
    path: `/repos/${slug}/branches/main/protection`,
    body: {
      required_status_checks: null,
      enforce_admins: true,
      required_pull_request_reviews: null,
      restrictions: null,
      allow_force_pushes: allowForcePush,
      allow_deletions: false,
    },
  },
];

if (dryRun) {
  for (const r of requests) console.log(`${r.method} ${API}${r.path}\n${JSON.stringify(r.body, null, 2)}\n`);
  process.exit(0);
}

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!token) {
  console.error("github-settings: set GITHUB_TOKEN (a token with admin rights on the repository), or pass --dry-run");
  process.exit(1);
}

let failed = false;
for (const r of requests) {
  const res = await fetch(`${API}${r.path}`, {
    method: r.method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-github-api-version": "2022-11-28",
    },
    body: JSON.stringify(r.body),
  });
  console.log(`${res.ok ? "ok  " : "FAIL"} ${r.method} ${r.path} ${res.status}`);
  if (!res.ok) {
    failed = true;
    console.log(await res.text());
  }
}
if (allowForcePush && !failed)
  console.log("main now accepts force-pushes; run again without --allow-force-push after the rewrite");
process.exit(failed ? 1 : 0);
