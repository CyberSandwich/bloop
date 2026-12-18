// The local dev trees (public/dev/, gitignored public/proto/) reach dist/ only from a DEV_BUILD build, and no deploy
// path runs with DEV_BUILD set. Project `node`: files and child processes only.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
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
  it("a plain build leaves out dev/ and proto/, a dev build holds them and an earlier build's v/ file, and DEV_PRUNE=1 or a plain build after it deletes them", () => {
    const root = mkdtempSync(join(tmpdir(), "bloop-dev-build-"));
    const old = join(root, "dist", "v", "000000000000", "old.js");
    try {
      for (const rel of ["a.html", "dev/x.html", "proto/y.json"]) {
        mkdirSync(join(root, "public", rel, ".."), { recursive: true });
        writeFileSync(join(root, "public", rel), "x");
      }
      for (const [dev, prune, oldHeld] of [
        [false, "", false],
        [true, "", true],
        [true, "1", false],
        [false, "", false],
      ] as const) {
        mkdirSync(join(old, ".."), { recursive: true });
        writeFileSync(old, "x");
        const built = spawnSync(process.execPath, [join(REPO, "tools", "build-assets-cli.mjs"), root], {
          encoding: "utf8",
          env: { ...process.env, DEV_BUILD: dev ? "1" : "", DEV_PRUNE: prune },
        });
        expect(built.status, built.stderr).toBe(0);
        const held = ["a.html", "dev/x.html", "proto/y.json"].map((rel) => existsSync(join(root, "dist", rel)));
        expect(held, `DEV_BUILD ${dev}`).toEqual([true, dev, dev]);
        expect(existsSync(old), `DEV_BUILD ${dev} DEV_PRUNE ${prune}`).toBe(oldHeld);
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

  it("no product file names dev code", () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(js|html)$/.test(name) && /dev\/(modes|stage)/.test(readFileSync(path, "utf8"))) found.push(path);
      }
    };
    walk(join(REPO, "public", "js"));
    expect(found).toEqual([]);
  });
});
