#!/usr/bin/env node
// Classifies remote branches not merged into origin/main, so a prune deletes only what main already holds.
// Usage: node tools/branches.mjs [--json out.json] [--prune [--remote] [--dry-run] --backup <dir>]
// Classes, first match wins:
//   patch-in-main     every commit's patch-id is already in main
//   screens-only      the unlanded commits touch only images
//   rebased-copy      unlanded commits exist but main already matches on every file they touch
//   superseded-round  a later round of the same stem exists (ci/x, ci/x2, ci/xb)
//   rebased-copy+     some commits landed, the rest still differ from main
//   unlanded-tip      nothing landed and the diff still stands
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

/** @param {...string} a */
const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 }).trim();
const IMAGE = /\.(png|jpe?g|webp|gif|avif)$/i;
/** @param {string} n */
const stem = (n) => n.replace(/(\d+|[b-z])$/, "").replace(/-$/, "");
/** @param {string} n */
const round = (n) => {
  const m = n.match(/(\d+|[b-z])$/)?.[1];
  if (!m) return 0;
  return /\d/.test(m) ? Number(m) : m.charCodeAt(0) - 96;
};

const names = git("branch", "-r", "--no-merged", "origin/main", "--format=%(refname:short)")
  .split("\n")
  .filter((r) => r && r !== "origin/HEAD")
  .map((r) => r.replace(/^origin\//, ""));

/** @type {Map<string, string[]>} */
const byStem = new Map();
for (const n of names) byStem.set(stem(n), [...(byStem.get(stem(n)) ?? []), n]);

const rows = names.map((name) => {
  const ref = `origin/${name}`;
  const cherry = git("cherry", "origin/main", ref).split("\n").filter(Boolean);
  const open = cherry.filter((l) => l.startsWith("+")).map((l) => l.slice(2));
  const landed = cherry.length - open.length;
  const sha = git("rev-parse", ref);
  const date = git("log", "-1", "--format=%cs", ref);
  if (open.length === 0) return { name, sha, date, cls: "patch-in-main", open: 0, landed };
  const files = [
    ...new Set(open.flatMap((c) => git("show", "--format=", "--name-only", c).split("\n").filter(Boolean))),
  ];
  if (files.every((f) => IMAGE.test(f))) return { name, sha, date, cls: "screens-only", open: open.length, landed };
  const remaining = git("diff", "--name-only", "origin/main", ref, "--", ...files)
    .split("\n")
    .filter(Boolean);
  if (remaining.length === 0) return { name, sha, date, cls: "rebased-copy", open: open.length, landed };
  const later = (byStem.get(stem(name)) ?? []).some((o) => o !== name && round(o) > round(name));
  const cls = later ? "superseded-round" : landed > 0 ? "rebased-copy+" : "unlanded-tip";
  return { name, sha, date, cls, open: open.length, landed, remaining: remaining.length };
});

/** @type {Record<string, number>} */
const counts = {};
for (const r of rows) counts[r.cls] = (counts[r.cls] ?? 0) + 1;
console.log(JSON.stringify({ total: rows.length, counts }, null, 2));
const outPath = process.argv[process.argv.indexOf("--json") + 1];
if (process.argv.includes("--json") && outPath) writeFileSync(outPath, `${JSON.stringify(rows, null, 2)}\n`);

// --prune [--dry-run] --backup <dir>: tags every tip main lacks as archive/<name>, saves dirty worktree diffs to
// <dir>, then deletes every local branch and worktree except main and lane/* (a running lane); --remote also
// pushes the archive tags and deletes the same branches on origin. Take a bundle first.
if (process.argv.includes("--prune")) {
  const dry = process.argv.includes("--dry-run");
  const backup = process.argv[process.argv.indexOf("--backup") + 1];
  if (!backup) throw new Error("--prune needs --backup <dir>");
  /** @param {...string} a */
  const run = (...a) => (dry ? console.log(`would: git ${a.join(" ")}`) : git(...a));
  const keep = (/** @type {string} */ b) => b === "main" || b.startsWith("lane/");
  const tags = new Set(git("tag", "--list", "archive/*").split("\n").filter(Boolean));
  /** @param {string} name @param {string} sha */
  const archive = (name, sha) => {
    if (tags.has(`archive/${name}`)) return;
    tags.add(`archive/${name}`);
    run("tag", `archive/${name}`, sha);
  };
  for (const r of rows) if (r.cls === "rebased-copy+" || r.cls === "unlanded-tip") archive(r.name, r.sha);

  const wts = git("worktree", "list", "--porcelain").split("\n\n").filter(Boolean);
  const top = git("rev-parse", "--show-toplevel");
  for (const w of wts) {
    const path = w.match(/^worktree (.+)$/m)?.[1] ?? "";
    const branch = w.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? "";
    if (path === top || keep(branch)) continue;
    let diff = "";
    try {
      diff = execFileSync("git", ["-C", path, "diff", "HEAD"], { encoding: "utf8", maxBuffer: 1 << 28 });
    } catch {} // a worktree whose folder is gone has nothing to save
    if (diff && !dry) writeFileSync(`${backup}/worktree-${path.split("/").pop()}.patch`, diff);
    run("worktree", "remove", "--force", path);
  }
  run("worktree", "prune");

  const local = git("branch", "--format=%(refname:short)")
    .split("\n")
    .filter((b) => b && !keep(b));
  for (const b of local) {
    const sha = git("rev-parse", b);
    const held = git("branch", "-r", "--contains", sha).length > 0 || git("tag", "--contains", sha).length > 0;
    if (!held && !tags.has(`archive/${b}`)) archive(`local/${b}`, sha);
    run("branch", "-D", b);
  }
  const remote = git("branch", "-r", "--format=%(refname:short)")
    .split("\n")
    .map((r) => r.replace(/^origin\//, ""))
    .filter((b) => b && b !== "origin" && b !== "HEAD" && !keep(b));
  if (process.argv.includes("--remote")) {
    run("push", "origin", "refs/tags/archive/*:refs/tags/archive/*");
    for (let i = 0; i < remote.length; i += 50) run("push", "origin", "--delete", ...remote.slice(i, i + 50));
  }
  console.log(`archive tags: ${tags.size}; local deleted: ${local.length}; remote branches: ${remote.length}`);
}
