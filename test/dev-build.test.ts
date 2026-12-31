// The local dev trees (public/dev/, gitignored public/proto/) reach dist/ only from a DEV_BUILD build, and no deploy
// path runs with DEV_BUILD set. Project `node`: files and child processes only.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REPO = join(import.meta.dirname, "..");

describe("SITE-10 the dev trees in dist/", () => {
  it("a dev build holds dev/ and proto/, and a plain build after it deletes them", () => {
    const root = mkdtempSync(join(tmpdir(), "bloop-dev-build-"));
    try {
      for (const rel of ["a.html", "dev/x.html", "proto/y.json"]) {
        mkdirSync(join(root, "public", rel, ".."), { recursive: true });
        writeFileSync(join(root, "public", rel), "x");
      }
      for (const dev of [true, false]) {
        const built = spawnSync(process.execPath, [join(REPO, "tools", "build-assets-cli.mjs"), root], {
          encoding: "utf8",
          env: { ...process.env, DEV_BUILD: dev ? "1" : "" },
        });
        expect(built.status, built.stderr).toBe(0);
        const held = ["a.html", "dev/x.html", "proto/y.json"].map((rel) => existsSync(join(root, "dist", rel)));
        expect(held, `DEV_BUILD ${dev}`).toEqual([true, dev, dev]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("SITE-10 tools/pinned-wrangler.mjs refuses to run a deploy with DEV_BUILD set", () => {
    const refused = spawnSync(process.execPath, [join(REPO, "tools/pinned-wrangler.mjs"), "deploy"], {
      encoding: "utf8",
      env: { ...process.env, DEV_BUILD: "1" },
    });
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("DEV_BUILD is set");
  });
});
