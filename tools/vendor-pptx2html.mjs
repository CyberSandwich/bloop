// Vendors the PPTX2HTML converter and player (ADR in repo-decisions, animated view) into public/js/vendor/pptx2html-<hash>/.
// The tarball is untrusted: it is hashed before it is read, extracted into a fresh folder under the OS temp dir, and only
// read as text. No upstream script, install or build file runs; the repo's own pinned esbuild bundles the two entry points
// with the options of upstream tools/build.mjs, so the bytes come from our lockfile. The hunks of pptx2html-patches.mjs
// are applied to the source first; test/pptx2html-vendor.test.ts proves those that keep a deck harmless.
// usage: node tools/vendor-pptx2html.mjs <tarball> <commit sha>, then (this tool runs it) tools/rehash-immutable.mjs.
// Update: add the new commit and its tarball sha256 to PINNED in a lane of its own, after an opus diff review of src.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { ROOT } from "./lib.mjs";
import { PATCHES } from "./pptx2html-patches.mjs";
import { rehash } from "./rehash-immutable.mjs";

/** commit sha to the sha256 of its github tarball (codeload.github.com/g21589/PPTX2HTML/tar.gz/<sha>) */
const PINNED = {
  c8a96ebef4516e9d483c0bc54c61a3245c15aeb4: "5bd59df434cb7e9e7b0f8d4ed9f3ea2457bb276300e264b6ca4b22c5a07ec67a",
};

const [tarball, commit] = process.argv.slice(2);
if (!tarball || !commit) throw new Error("usage: node tools/vendor-pptx2html.mjs <tarball> <commit sha>");
const pinned = PINNED[/** @type {keyof typeof PINNED} */ (commit)];
if (!pinned) throw new Error(`${commit} is not in PINNED: review its src diff, then add it with its tarball sha256`);
const bytes = readFileSync(tarball);
const actual = createHash("sha256").update(bytes).digest("hex");
if (actual !== pinned) throw new Error(`tarball sha256 ${actual} is not the pinned ${pinned}`);

// Refuse a member that could land outside the extraction folder or is a link, before anything is written.
const list = (/** @type {string} */ flags) => {
  const r = spawnSync("tar", [flags, tarball], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error("tar could not list the tarball");
  return r.stdout.split("\n").filter(Boolean);
};
for (const name of list("-tzf")) {
  if (name.startsWith("/") || name.split("/").includes("..")) throw new Error(`refusing tar member: ${name}`);
}
for (const line of list("-tvzf")) {
  if (!/^[-d]/.test(line)) throw new Error(`refusing a link or device in the tarball: ${line}`);
}
const work = mkdtempSync(join(tmpdir(), "pptx2html-"));
try {
  if (spawnSync("tar", ["-xzf", tarball, "-C", work]).status !== 0) throw new Error("tar extract failed");
  const top = readdirSync(work);
  if (top.length !== 1 || top[0] !== `PPTX2HTML-${commit}`) throw new Error(`unexpected tarball layout: ${top.join()}`);
  const src = join(work, top[0]);
  for (const { finding, file, find, replace } of PATCHES) {
    const text = readFileSync(join(src, file), "utf8");
    const parts = text.split(find);
    if (parts.length !== 2)
      throw new Error(`patch "${finding}" no longer applies to ${file} (${parts.length - 1} matches)`);
    writeFileSync(join(src, file), parts.join(replace));
  }

  const banner = {
    js: `/*! pptx2html ${commit.slice(0, 7)} (https://github.com/g21589/PPTX2HTML, MIT), bundled by tools/vendor-pptx2html.mjs */`,
  };
  // absWorkingDir keeps the random temp path out of esbuild's per-module `// path` comments.
  const common = {
    absWorkingDir: src,
    bundle: true,
    target: ["es2019"],
    write: false,
    legalComments: /** @type {const} */ ("none"),
    banner,
    logLevel: /** @type {const} */ ("warning"),
  };
  // convert() keeps a copy of the player for its inline mode; the player is vendored apart, so that import is empty.
  const stubPlayer = {
    name: "stub-player-source",
    setup(/** @type {import("esbuild").PluginBuild} */ b) {
      b.onLoad({ filter: /generated[\\/]player-source\.js$/ }, () => ({
        contents: 'export const PLAYER_SOURCE = "";',
        loader: "js",
      }));
    },
  };
  const converter = await build({
    ...common,
    entryPoints: [join(src, "src/index.js")],
    format: "esm",
    plugins: [stubPlayer],
  });
  const player = await build({
    ...common,
    entryPoints: [join(src, "src/runtime/standalone.js")],
    format: "iife",
    minify: true,
  });

  const vendor = `${ROOT}public/js/vendor/`;
  const old = readdirSync(vendor).find((name) => name.startsWith("pptx2html-"));
  const dir = `${vendor}${old ?? "pptx2html-1eb0b518"}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  writeFileSync(`${dir}/pptx2html.js`, converter.outputFiles?.[0]?.text ?? "");
  writeFileSync(`${dir}/player.js`, player.outputFiles?.[0]?.text ?? "");
  writeFileSync(`${dir}/LICENSE`, readFileSync(join(src, "LICENSE")));
  for (const file of ["pptx2html.js", "player.js"]) {
    if (readFileSync(`${dir}/${file}`).length < 10_000) throw new Error(`${file} is empty or truncated`);
    if (spawnSync(process.execPath, ["--check", `${dir}/${file}`]).status !== 0)
      throw new Error(`${file} does not parse`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
const renames = rehash();
console.log([...renames].map(([from, to]) => `${from} -> ${to}`).join("\n") || "unit name unchanged");
