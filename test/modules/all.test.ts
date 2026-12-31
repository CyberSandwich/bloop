// One test over every module: a new one brings its folder, its two lines and its examples, and is tried here without a
// line of its own. Project `node`.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { RULES } from "../../public/js/modules/rules.js";
import { faults } from "./trial.ts";

const FOLDER = resolve(import.meta.dirname, "../../public/js/modules");
/** By a computed name: index.js leads to the views, which this project's types do not know. */
const { MODULES } = (await import(`${FOLDER}/index.js`)) as {
  MODULES: Record<string, { presets: { name: string; setup: unknown }[] }>;
};

describe("every module", () => {
  it("holds its limits and reads all it ever saved, and its presets start", () => {
    const wrong = Object.entries(RULES).flatMap(([id, rules]) => {
      const path = resolve(import.meta.dirname, `examples/${id}.json`);
      if (!existsSync(path)) return [`${id}: test/modules/examples/${id}.json is missing`];
      const examples = JSON.parse(readFileSync(path, "utf8"));
      return faults(rules, examples, MODULES[id]?.presets).map((fault) => `${id}: ${fault}`);
    });
    expect(wrong).toEqual([]);
  });
});
