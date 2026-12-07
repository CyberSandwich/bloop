// Whether a pushed sha is in origin/main's history. Imports nothing from lib.mjs, so the test project can load it.
import { spawnSync } from "node:child_process";

/** True when `sha` is on origin/main after a best-effort fetch (a push that lost a race leaves it out).
 * @param {string} sha @param {string} cwd */
export function onOriginMain(sha, cwd) {
  spawnSync("git", ["fetch", "--quiet", "origin", "main"], { cwd });
  return spawnSync("git", ["merge-base", "--is-ancestor", sha, "origin/main"], { cwd }).status === 0;
}
