// The local dev trees (public/dev/, gitignored public/proto/) reach dist/ only from a DEV_BUILD build, and no deploy
// path runs with DEV_BUILD set. Project `node`: files and child processes only.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REPO = join(import.meta.dirname, "..");
/** The build CLI over a copy of a repo's public/, as `npm run dev` (DEV_BUILD=1) or a deploy runs it. */
const build = (root: string, dev = false) => {
  const run = spawnSync(process.execPath, [join(REPO, "tools", "build-assets-cli.mjs"), root], {
    encoding: "utf8",
    env: { ...process.env, DEV_BUILD: dev ? "1" : "" },
  });
  expect(run.status, run.stderr).toBe(0);
};

describe("SITE-10 the dev trees in dist/", () => {
  it("a plain build leaves out dev/ and proto/, a dev build holds them, and a plain build after it deletes them", () => {
    const root = mkdtempSync(join(tmpdir(), "bloop-dev-build-"));
    for (const [rel, body] of [
      ["public/a.html", "<html></html>"],
      ["public/dev/x.html", "<html></html>"],
      ["public/proto/y.css", "a{}"],
    ] as const) {
      mkdirSync(join(root, rel, ".."), { recursive: true });
      writeFileSync(join(root, rel), body);
    }
    const held = () => ["a.html", "dev/x.html", "proto/y.css"].map((rel) => existsSync(join(root, "dist", rel)));
    build(root);
    expect(held()).toEqual([true, false, false]);
    build(root, true);
    expect(held()).toEqual([true, true, true]);
    build(root);
    expect(held()).toEqual([true, false, false]);
  });

  it.each(["hotfix.mjs", "pinned-wrangler.mjs"])(
    "SITE-10 tools/%s refuses to run a deploy with DEV_BUILD set",
    (tool) => {
      const run = spawnSync(
        process.execPath,
        [join(REPO, "tools", tool), ...(tool === "hotfix.mjs" ? ["--dry-run"] : ["deploy"])],
        {
          encoding: "utf8",
          env: { ...process.env, DEV_BUILD: "1" },
        },
      );
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain("DEV_BUILD is set");
    },
  );
});
