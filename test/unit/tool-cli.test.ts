import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TOOLS = fileURLToPath(new URL("../../tools/", import.meta.url));

describe("tool CLIs run when reached through a symlink", () => {
  it("every tools/*.mjs that checks it runs as main compares real paths on both sides", () => {
    const plain = readdirSync(TOOLS)
      .filter((f) => f.endsWith(".mjs"))
      .filter((f) => {
        const src = readFileSync(join(TOOLS, f), "utf8");
        const guard = src.split("\n").find((l) => /process\.argv\[1\]/.test(l) && /import\.meta\.url/.test(l));
        return (
          guard != null &&
          !/realpathSync\(process\.argv\[1\]\).*realpathSync\(fileURLToPath\(import\.meta\.url\)\)/.test(guard)
        );
      });
    expect(plain).toEqual([]);
  });
});
