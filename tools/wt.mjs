// Lane worktrees with the private files an agent needs, which git never carries:
//   node tools/wt.mjs <slug>        ~/.local/git/bloop-wt/<slug> (or $BLOOP_WT_DIR/<slug>) on lane/<slug>, with
//                                   CLAUDE.md, internal, tasks, .claude (the Stop hook and the --no-verify deny),
//                                   node_modules and public/proto symlinked from the main checkout; a new lane/<slug>
//                                   starts at origin/main, an existing one is checked out again (a lost worktree)
//   node tools/wt.mjs done <slug>   removes that worktree and its branch; refuses a branch origin/main does not hold
//                                   unless --force
// Not $TMPDIR: tmp cleanup deleted live worktrees with unpushed work.
// The symlinks are files to git, so .gitignore names them with no trailing slash.
import { existsSync, lstatSync, realpathSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fail, git, MAIN } from "./lib.mjs";

const LINKS = ["CLAUDE.md", "internal", "tasks", ".claude", "node_modules", "public/proto"];
const SLUG = /^[a-z0-9][a-z0-9-]{0,40}$/;

const args = process.argv.slice(2);
const force = args.includes("--force");
const [verb, maybeSlug] = args.filter((a) => a !== "--force");
const done = verb === "done";
const slug = done ? maybeSlug : verb;
if (!slug || !SLUG.test(slug)) fail("usage: node tools/wt.mjs <slug> | done <slug> [--force]  (slug: a-z, 0-9, -)");
const branch = `lane/${slug}`;
const path = join(resolve(process.env.BLOOP_WT_DIR || join(homedir(), ".local/git/bloop-wt")), slug);

if (done) {
  // The worktree is found by its branch, not by path: older lanes live under $TMPDIR.
  const listed = git(["worktree", "list", "--porcelain"], MAIN).out.split("\n\n");
  const mine = listed.find((entry) => entry.split("\n").includes(`branch refs/heads/${branch}`));
  const at = mine?.split("\n")[0]?.slice("worktree ".length) ?? path;
  if (existsSync(at)) {
    // Vitest's cache is written as untracked files the worktree removal would refuse; it is disposable.
    rmSync(join(at, ".vitest"), { recursive: true, force: true });
    for (const name of LINKS) if (isLink(join(at, name))) unlinkSync(join(at, name));
    const removed = git(["worktree", "remove", at], MAIN);
    if (!removed.ok) fail(`${removed.err}\nCommit or discard the changes there first.`);
  }
  git(["worktree", "prune"], MAIN);
  if (git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], MAIN).ok) {
    const held = git(["merge-base", "--is-ancestor", branch, "origin/main"], MAIN).ok;
    if (!held && !force) fail(`${branch} has commits origin/main lacks; land them, or rerun with --force to drop them`);
    const deleted = git(["branch", "-D", branch], MAIN);
    if (!deleted.ok) fail(deleted.err);
  }
  console.log(`removed ${at} and ${branch}`);
  process.exit(0);
}

if (existsSync(path)) fail(`${path} exists; run: node tools/wt.mjs done ${slug}`);
const fetched = git(["fetch", "--quiet", "origin", "main"], MAIN);
if (!fetched.ok) console.warn(`wt: fetch failed, branching off the local origin/main\n${fetched.err}`);
// node_modules is linked from the main checkout, so a lockfile change on origin/main it lacks gives the lane stale tools.
const lock = git(["diff", "--quiet", "origin/main", "--", "package-lock.json"], MAIN);
if (!lock.ok) {
  // node_modules may be a link to an install elsewhere; `npm ci` in the checkout would replace the link with a folder.
  const modules = join(MAIN, "node_modules");
  const home = isLink(modules) ? dirname(realpathSync(modules)) : MAIN;
  const copy = home === MAIN ? "" : `cp "${MAIN}/package.json" "${MAIN}/package-lock.json" "${home}/" && `;
  fail(`the main checkout's dependencies are behind origin/main; first run:
  git -C "${MAIN}" merge --ff-only origin/main && ${copy}npm --prefix "${home}" ci --cache "$TMPDIR/npm"`);
}
// --no-track: setting an upstream writes .git/config, which the agent sandbox refuses.
const exists = git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], MAIN).ok;
const added = git(
  exists
    ? ["worktree", "add", "--quiet", path, branch]
    : ["worktree", "add", "--quiet", "--no-track", "-b", branch, path, "origin/main"],
  MAIN,
);
if (!added.ok) fail(added.err);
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
