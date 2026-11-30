// tools/facts.mjs writes .facts/ from the code owners, so an agent reads the code's answer, not a doc's.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SPAWN_TIMEOUT } from "./spawn.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const facts = (name: string) => readFileSync(`${ROOT}.facts/${name}.txt`, "utf8");

describe("tools/facts.mjs", { timeout: SPAWN_TIMEOUT }, () => {
  const run = spawnSync(process.execPath, [`${ROOT}tools/facts.mjs`], { encoding: "utf8" });

  it("runs", () => {
    expect(run.status, run.stderr).toBe(0);
  });

  it("states a deployed var, a default, an unset secret, an error code, a route, a table and a token", () => {
    expect(facts("config")).toContain("TRASH_DAYS = 30  #");
    expect(facts("config")).toMatch(/^LINK_BINDING_DEFAULT = log /m);
    expect(facts("config")).toMatch(/^HASH_PEPPER = \(unset\)/m);
    expect(facts("errors")).toContain("code_expired 410");
    expect(facts("routes")).toContain("/library member page");
    expect(facts("schema")).toMatch(/^0001_init\.sql table room$/m);
    expect(facts("tokens")).toMatch(/^--paper: /m);
    expect(facts("headers")).toContain("landing: default-src 'none'");
  });
});
