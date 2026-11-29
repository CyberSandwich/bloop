#!/usr/bin/env node
// Classifies remote branches not merged into origin/main, so a prune deletes only what main already holds.
// Usage: node tools/branches.mjs [--json out.json]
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
