// `npm run dev` warns on a key `.dev.vars` lacks from the example, and the example carries what local sign-in needs.
// Project `node`.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { keysOf, missingKeys } from "../tools/dev-vars.mjs";

describe("dev vars", () => {
  it("names the keys an older copy lacks, ignoring comments and values", () => {
    const example = "# A=1\nTEST_TIMING=1\nB=x\nC=\n";
    expect(missingKeys(example, "B=other\n")).toEqual(["TEST_TIMING", "C"]);
    expect(missingKeys(example, example)).toEqual([]);
  });

  it("the example sets TEST_TIMING, which local email sign-in answers 403 without, and an admin to bootstrap with", () => {
    const keys = keysOf(readFileSync(".dev.vars.example", "utf8"));
    expect(keys).toEqual(expect.arrayContaining(["TEST_TIMING", "ADMIN_EMAILS"]));
  });
});
