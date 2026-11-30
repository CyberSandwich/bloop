import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const DIR = fileURLToPath(new URL("./", import.meta.url));

describe("unit tests that start a process", () => {
  it("each one runs under SPAWN_TIMEOUT, never vitest's 5 s default", () => {
    const missing = readdirSync(DIR)
      .filter((f) => f.endsWith(".test.ts"))
      .filter((f) => {
        const src = readFileSync(`${DIR}${f}`, "utf8");
        return /from "node:child_process"/.test(src) && !/timeout: SPAWN_TIMEOUT/.test(src);
      });
    expect(missing).toEqual([]);
  });
});
