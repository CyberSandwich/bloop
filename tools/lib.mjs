// What the repo's node tools share: where the checkout is, where the main checkout is, git, and how to stop.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** This checkout, with a trailing slash. */
export const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The main checkout, which owns the gitignored files. A lane worktree's `.git` is a file naming its gitdir, and the
 * gitdir's `commondir` leads to the main `.git`. Reads files, so a token-holding CI job spawns nothing to learn it. */
export const MAIN = (() => {
  try {
    const gitdir = resolve(ROOT, /^gitdir: (.+)$/m.exec(readFileSync(`${ROOT}.git`, "utf8"))?.[1] ?? "");
    return dirname(resolve(gitdir, readFileSync(`${gitdir}/commondir`, "utf8").trim()));
  } catch {
    // `.git` is a directory (the main checkout, or CI's clone): this is the main checkout.
    return ROOT.replace(/\/$/, "");
  }
})();

/** @param {string[]} args @param {string} [cwd] @returns {{ ok: boolean, out: string, err: string }} trimmed stdout and stderr */
export function git(args, cwd = ROOT) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}

/** `owner/repo` of the origin remote, so a tool never names the repo itself. */
export function repoSlug() {
  const url = git(["remote", "get-url", "origin"]).out;
  return /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url)?.[1] ?? fail("origin is not a github.com remote");
}

/** Prints `<tool>: <msg>` and exits 1.
 * @param {string} msg @returns {never} */
export function fail(msg) {
  console.error(`${basename(process.argv[1] ?? "tool", ".mjs")}: ${msg}`);
  process.exit(1);
}
