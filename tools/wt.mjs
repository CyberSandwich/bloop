// Lane worktrees with the private files an agent needs, which git never carries:
//   node tools/wt.mjs <slug>        $TMPDIR/bloop-<slug> on lane/<slug> off origin/main, with CLAUDE.md, internal,
//                                   tasks, .claude (the Stop hook and the --no-verify deny) and node_modules
//                                   symlinked from the main checkout
//   node tools/wt.mjs done <slug>   removes that worktree and its branch; refuses a branch origin/main does not hold
//                                   unless --force
// The symlinks are files to git, so .gitignore names them with no trailing slash.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LINKS = ["CLAUDE.md", "internal", "tasks", ".claude", "node_modules"];
const SLUG = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** @param {string[]} args @param {string} [cwd] */
function git(args, cwd = fileURLToPath(new URL("../", import.meta.url))) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

/** @param {string} msg @returns {never} */
function fail(msg) {
  console.error(`wt: ${msg}`);
  process.exit(1);
}

// The main checkout owns the private files; from inside a lane worktree, the common git dir leads back to it.
const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
if (!common.ok) fail(common.out);
const MAIN = dirname(common.out);

const args = process.argv.slice(2);
const force = args.includes("--force");
const [verb, maybeSlug] = args.filter((a) => a !== "--force");
const done = verb === "done";
const slug = done ? maybeSlug : verb;
if (!slug || !SLUG.test(slug)) fail("usage: node tools/wt.mjs <slug> | done <slug> [--force]  (slug: a-z, 0-9, -)");
const branch = `lane/${slug}`;
const path = join(resolve(process.env.TMPDIR || tmpdir()), `bloop-${slug}`);

if (done) {
  if (existsSync(path)) {
    // Vitest's cache is written as untracked files the worktree removal would refuse; it is disposable.
    rmSync(join(path, ".vitest"), { recursive: true, force: true });
    for (const name of LINKS) if (isLink(join(path, name))) unlinkSync(join(path, name));
    const removed = git(["worktree", "remove", path], MAIN);
    if (!removed.ok) fail(`${removed.out}\nCommit or discard the changes there first.`);
  }
  git(["worktree", "prune"], MAIN);
  if (git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], MAIN).ok) {
    const held = git(["merge-base", "--is-ancestor", branch, "origin/main"], MAIN).ok;
    if (!held && !force) fail(`${branch} has commits origin/main lacks; land them, or rerun with --force to drop them`);
    const deleted = git(["branch", "-D", branch], MAIN);
    if (!deleted.ok) fail(deleted.out);
  }
  console.log(`removed ${path} and ${branch}`);
  process.exit(0);
}

if (existsSync(path)) fail(`${path} exists; run: node tools/wt.mjs done ${slug}`);
const fetched = git(["fetch", "--quiet", "origin", "main"], MAIN);
if (!fetched.ok) console.warn(`wt: fetch failed, branching off the local origin/main\n${fetched.out}`);
// node_modules is linked from the main checkout, so a lockfile change on origin/main it lacks gives the lane stale tools.
const lock = git(["diff", "--quiet", "origin/main", "--", "package-lock.json"], MAIN);
if (!lock.ok) {
  fail(`the main checkout's dependencies are behind origin/main; first run:
  git -C "${MAIN}" merge --ff-only origin/main && npm --prefix "${MAIN}" ci --cache "$TMPDIR/npm"`);
}
// --no-track: setting an upstream writes .git/config, which the agent sandbox refuses.
const added = git(["worktree", "add", "--quiet", "--no-track", "-b", branch, path, "origin/main"], MAIN);
if (!added.ok) fail(added.out);
for (const name of LINKS) {
  const target = join(MAIN, name);
  if (!existsSync(target)) {
    console.warn(`wt: ${target} is missing; not linked`);
    continue;
  }
  const at = join(path, name);
  if (existsSync(at) || isLink(at)) fail(`${at} already exists in the checkout; is ${name} tracked?`);
  symlinkSync(target, at);
}
console.log(path);

/** @param {string} p */
function isLink(p) {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}
