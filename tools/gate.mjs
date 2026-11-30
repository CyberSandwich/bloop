// The one command before pushing, also the pre-push hook, the Claude Code Stop hook and CI's check job:
//   node tools/gate.mjs
// Prints each step's time and the total. Exit 1 when a blocking step fails; WARN lines never fail.
// The leak-check script lives outside the repo: `git config gate.leakCheck <path>` names it, unset skips the step.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const TARGET_S = 60;
// Flips on when the phase 2 suite lands: the gate then fails past twice its target.
const ENFORCE_TIME = false;
const BIOME_EXT = /\.(?:[cm]?[jt]s|json|jsonc|css|html)$/;
const BUDGETS = [
  { file: "CLAUDE.md", max: 5000, unit: "bytes" },
  { file: "tasks/todo.md", max: 80, unit: "lines" },
  { file: "tasks/lessons.md", max: 30, unit: "lines" },
];
// GATE_SKIP=integration,size names steps to leave out, each reported as SKIPPED. The Claude Code sandbox cannot run the
// integration suite to the end (wrangler dev resets connections there), so CI is where that step is proven.
const SKIP = new Set((process.env.GATE_SKIP ?? "").split(",").filter(Boolean));
const PRIVATE_PATH = /^(?:internal|tasks)\/|(?:^|\/)CLAUDE\.md$|Mobile Documents|\/Users\//;

/** @param {string[]} args @returns {string} */
const git = (args) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8" }).stdout.trim();
const lines = (/** @type {string} */ s) => (s ? s.split("\n") : []);
const bin = (/** @type {string} */ name) => `${ROOT}node_modules/.bin/${name}`;

/** Runs a command; resolves with its exit code and combined output.
 * @param {string} cmd @param {string[]} args @returns {Promise<{ code: number, out: string }>} */
function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: ROOT, env: process.env });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    child.on("error", (e) => resolve({ code: 1, out: String(e) }));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

const npm = (/** @type {string} */ script) => () => run("npm", ["run", "--silent", script]);

async function format() {
  const base = git(["rev-parse", "--verify", "--quiet", "origin/main"]) ? "origin/main" : "HEAD";
  const files = [
    ...new Set([
      ...lines(git(["diff", "--name-only", "--diff-filter=d", base])),
      ...lines(git(["ls-files", "--others", "--exclude-standard"])),
    ]),
  ].filter((f) => BIOME_EXT.test(f) && existsSync(`${ROOT}${f}`));
  if (files.length === 0) return { code: 0, out: "" };
  const before = git(["status", "--porcelain"]);
  const result = await run(bin("biome"), ["check", "--write", "--no-errors-on-unmatched", ...files]);
  const after = git(["status", "--porcelain"]);
  const note = before === after ? "" : "biome rewrote files: commit them\n";
  return { code: result.code, out: note + result.out };
}

/** Builds pages and dist/, then .facts/. The build also rewrites a hand page's regions: a diff means the commit is missing them. */
async function build() {
  const before = git(["status", "--porcelain"]);
  const result = await run("npm", ["run", "--silent", "build"]);
  if (result.code !== 0) return result;
  if (git(["status", "--porcelain"]) !== before)
    return { code: 1, out: `build changed tracked files, commit them:\n${git(["status", "--short"])}\n` };
  return run("npm", ["run", "--silent", "facts"]);
}

/** The three first-load budgets, printed on every run; only a size over its limit blocks. */
async function size() {
  const result = await run(bin("size-limit"), ["--json"]);
  /** @type {{ name: string, size: number, sizeLimit: number, passed: boolean }[]} */
  let entries;
  try {
    entries = JSON.parse(result.out);
  } catch {
    return { code: 1, out: `size-limit gave no JSON:\n${result.out}` };
  }
  const out = entries
    .map((e) => `${e.passed ? "ok  " : "OVER"} ${e.name}: ${e.size} of ${e.sizeLimit} bytes gzip\n`)
    .join("");
  return { code: entries.every((e) => e.passed) ? 0 : 1, out, show: true };
}

function budgets() {
  const over = [];
  for (const { file, max, unit } of BUDGETS) {
    if (!existsSync(`${ROOT}${file}`)) continue;
    const text = readFileSync(`${ROOT}${file}`, "utf8");
    const n = unit === "bytes" ? Buffer.byteLength(text) : text.split("\n").length - 1;
    if (n > max) over.push(`WARN budget: ${file} is ${n} ${unit}, cap ${max}`);
  }
  return Promise.resolve({ code: 0, out: over.join("\n") });
}

async function leak() {
  const script = git(["config", "--get", "gate.leakCheck"]);
  if (!script || !existsSync(script)) return { code: 0, out: "skipped (gate.leakCheck unset)\n" };
  const base = git(["rev-parse", "--verify", "--quiet", "origin/main"]);
  if (!base || base === git(["rev-parse", "HEAD"]))
    return { code: 0, out: "skipped (no commits ahead of origin/main)\n" };
  return run(script, [ROOT, "--range", "origin/main..HEAD"]);
}

function trackedPaths() {
  const bad = lines(git(["ls-files"])).filter((f) => PRIVATE_PATH.test(f));
  return Promise.resolve({ code: bad.length ? 1 : 0, out: bad.map((f) => `tracked private path: ${f}`).join("\n") });
}

/** @type {{ name: string, fn: () => Promise<{ code: number, out: string, show?: boolean }> }[][]} */
const STAGES = [
  [{ name: "format+lint", fn: format }],
  [{ name: "build", fn: build }],
  [
    { name: "typecheck", fn: npm("typecheck") },
    { name: "unit", fn: npm("test") },
    { name: "integration", fn: npm("test:int") },
    { name: "new suite", fn: npm("test:new") },
    { name: "html-validate", fn: npm("html-validate") },
    { name: "size", fn: size },
    { name: "budgets", fn: budgets },
    { name: "tracked paths", fn: trackedPaths },
    { name: "leak-check", fn: leak },
  ],
];

const started = Date.now();
let failed = false;
for (const stage of STAGES) {
  if (failed) break;
  const results = await Promise.all(
    stage.map(async ({ name, fn }) => {
      const t = Date.now();
      const result = SKIP.has(name) ? { code: 0, out: "SKIPPED (GATE_SKIP)\n" } : await fn();
      return { name, ...result, s: (Date.now() - t) / 1000 };
    }),
  );
  for (const r of results) {
    console.log(`${r.code === 0 ? "ok  " : "FAIL"} ${r.name.padEnd(14)} ${r.s.toFixed(1)}s`);
    if (r.out.trim() && (r.code !== 0 || r.show || /WARN|rewrote|skipped/i.test(r.out))) console.log(r.out.trimEnd());
    if (r.code !== 0) failed = true;
  }
}
const total = (Date.now() - started) / 1000;
console.log(`gate ${failed ? "FAILED" : "passed"} in ${total.toFixed(1)}s (target ${TARGET_S}s)`);
if (!failed && total > TARGET_S * 2) {
  console.log(`WARN gate took more than twice its ${TARGET_S}s target`);
  if (ENFORCE_TIME) failed = true;
}
process.exit(failed ? 1 : 0);
