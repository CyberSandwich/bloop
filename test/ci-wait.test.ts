// ci-wait refuses a sha whose push never landed on origin/main. Project `node`.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { onOriginMain } from "../tools/landed.mjs";

// The pre-push hook runs the gate with GIT_DIR and friends set, which would aim every git call below at this repo.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];
const dir = mkdtempSync(join(tmpdir(), "ci-wait-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();
const commit = (cwd: string, name: string) => {
  writeFileSync(join(cwd, name), name);
  git(cwd, "add", name);
  git(cwd, "commit", "-q", "-m", name);
  return git(cwd, "rev-parse", "HEAD");
};

describe("ci-wait landing check", () => {
  it("accepts a sha on origin/main and rejects one whose push lost the race", () => {
    const origin = join(dir, "origin.git");
    const lane = join(dir, "lane");
    const rival = join(dir, "rival");
    git(dir, "init", "-q", "--bare", "-b", "main", origin);
    git(dir, "clone", "-q", origin, lane);
    git(dir, "clone", "-q", origin, rival);
    git(lane, "checkout", "-q", "-B", "main");
    git(rival, "checkout", "-q", "-B", "main");
    const base = commit(lane, "a");
    git(lane, "push", "-q", "origin", "main");
    git(rival, "pull", "-q", "origin", "main");
    const rivalSha = commit(rival, "b");
    git(rival, "push", "-q", "origin", "main");
    const lost = commit(lane, "c");
    expect(onOriginMain(base, lane)).toBe(true);
    expect(onOriginMain(rivalSha, lane)).toBe(true);
    expect(onOriginMain(lost, lane)).toBe(false);
    // About 16 git processes: near 5 s in the agent sandbox, so the default timeout flaked.
  }, 20_000);
});
