// The local dev trees (public/dev/, gitignored public/proto/) reach dist/ only from a DEV_BUILD build, and no deploy
// path runs with DEV_BUILD set. Project `node`: files and child processes only.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REPO = join(import.meta.dirname, "..");
/** A tool under tools/ as `npm run dev` (DEV_BUILD=1) or a deploy runs it. */
const run = (tool: string, args: string[], dev: boolean) =>
  spawnSync(process.execPath, [join(REPO, "tools", tool), ...args], {
    encoding: "utf8",
    env: { ...process.env, DEV_BUILD: dev ? "1" : "" },
  });

describe("SITE-10 the dev trees in dist/", () => {
  it("a plain build leaves out dev/ and proto/, a dev build holds them, and a plain build after it deletes them", () => {
    const root = mkdtempSync(join(tmpdir(), "bloop-dev-build-"));
    try {
      for (const rel of ["a.html", "dev/x.html", "proto/y.json"]) {
        mkdirSync(join(root, "public", rel, ".."), { recursive: true });
        writeFileSync(join(root, "public", rel), "x");
      }
      for (const dev of [false, true, false]) {
        const built = run("build-assets-cli.mjs", [root], dev);
        expect(built.status, built.stderr).toBe(0);
        const held = ["a.html", "dev/x.html", "proto/y.json"].map((rel) => existsSync(join(root, "dist", rel)));
        expect(held, `DEV_BUILD ${dev}`).toEqual([true, dev, dev]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a dev build keeps an earlier build's v/ file for a page still open; DEV_PRUNE=1 and a plain build delete it", () => {
    const root = mkdtempSync(join(tmpdir(), "bloop-dev-build-"));
    const old = join(root, "dist", "v", "000000000000", "old.js");
    try {
      mkdirSync(join(root, "public"), { recursive: true });
      writeFileSync(join(root, "public", "a.html"), "x");
      for (const [env, held] of [
        [{ DEV_BUILD: "1", DEV_PRUNE: "" }, true],
        [{ DEV_BUILD: "1", DEV_PRUNE: "1" }, false],
        [{ DEV_BUILD: "", DEV_PRUNE: "" }, false],
      ] as const) {
        mkdirSync(join(old, ".."), { recursive: true });
        writeFileSync(old, "x");
        const built = spawnSync(process.execPath, [join(REPO, "tools", "build-assets-cli.mjs"), root], {
          encoding: "utf8",
          env: { ...process.env, ...env },
        });
        expect(built.status, built.stderr).toBe(0);
        expect(existsSync(old), JSON.stringify(env)).toBe(held);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["hotfix.mjs", "--dry-run"],
    ["pinned-wrangler.mjs", "deploy"],
  ])("SITE-10 tools/%s refuses to run a deploy with DEV_BUILD set", (tool, arg) => {
    const refused = run(tool, [arg], true);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("DEV_BUILD is set");
  });
});
