// The fast lane for a fix that cannot wait for CI: gate, then `wrangler deploy`; CI runs on the push afterwards.
//   node tools/hotfix.mjs [--dry-run]
// A rollback cannot revert data, so a range that touches migrations/, wrangler.jsonc or a schema file prints
// "roll forward" and stops before anything runs. The range is origin/main..HEAD and, when `wrangler deployments list`
// is reachable (needs a login), the deployed commit..HEAD (CI deploys with `--message <sha>`).
// --dry-run prints the refusal or the commands it would run.
import { spawnSync } from "node:child_process";
import { fail, git, ROOT } from "./lib.mjs";

const DATA_PATHS = /^(?:migrations\/|wrangler\.jsonc$|src\/worker\/.*schema[^/]*$)/;
const dry = process.argv.includes("--dry-run");
if (process.argv.includes("--help")) {
  console.log(`Hotfix: node tools/hotfix.mjs [--dry-run]
Runs the gate, then wrangler deploy --message <sha>, then prints the rollback command (wrangler rollback <id>).
A range touching migrations/, wrangler.jsonc or a schema file is refused: roll forward instead.
--dry-run prints the refusal, or the commands it would run. Push to main afterwards; CI runs then.`);
  process.exit(0);
}
// wrangler deploy runs the build command, which adds public/dev/ and public/proto/ to dist/ when DEV_BUILD is set.
if (process.env.DEV_BUILD) fail("DEV_BUILD is set: unset it, a deploy must not ship the local dev trees.");

const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args, stdio = "pipe") =>
  spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: /** @type {any} */ (stdio) });
const wrangler = (/** @type {string[]} */ args, stdio = "pipe") => sh(`${ROOT}node_modules/.bin/wrangler`, args, stdio);
const changed = (/** @type {string} */ range) =>
  git(["diff", "--name-only", range])
    .out.split("\n")
    .filter((f) => DATA_PATHS.test(f));

/** The deployments, newest last; empty when wrangler has no login or the answer is not the expected JSON. */
function deployments() {
  const out = wrangler(["deployments", "list", "--json"]);
  try {
    return JSON.parse(out.stdout).sort((/** @type {any} */ a, /** @type {any} */ b) =>
      a.created_on.localeCompare(b.created_on),
    );
  } catch {
    return [];
  }
}
const versionOf = (/** @type {any} */ d) => d?.versions?.[0]?.version_id;

const live = deployments();
const deployed = live.at(-1);
const deployedSha = deployed?.annotations?.["workers/message"];
const ranges = ["origin/main..HEAD", ...(/^[0-9a-f]{40}$/.test(deployedSha ?? "") ? [`${deployedSha}..HEAD`] : [])];
const touched = [...new Set(ranges.flatMap(changed))];
if (touched.length > 0)
  fail(`roll forward, do not hotfix. ${touched.join(", ")} changed, and a rollback cannot revert data.`);
if (live.length === 0)
  console.log("hotfix: wrangler deployments unreachable (no login?); the deployed range was not checked");

const sha = git(["rev-parse", "HEAD"]).out;
if (dry) {
  console.log(`hotfix: dry run, ${ranges.join(" and ")} touch no migration, wrangler.jsonc or schema.`);
  console.log(`would run: node tools/gate.mjs, then wrangler deploy --message ${sha}`);
  console.log(`then print: wrangler rollback ${versionOf(live.at(-1)) ?? "<version id of the current deployment>"}`);
  process.exit(0);
}
if (sh("node", ["tools/gate.mjs"], "inherit").status !== 0) process.exit(1);
if (wrangler(["deploy", "--message", sha], "inherit").status !== 0) process.exit(1);
console.log(
  `hotfix: deployed ${sha}. Roll back with: npx wrangler rollback ${versionOf(deployed) ?? "<previous version id>"}`,
);
