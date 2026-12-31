// A module as a file: what the check on upload takes (the upload itself and the refusals are in uploads.test.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RULES } from "../public/js/modules/rules.js";
import { validate } from "../src/worker/seams/guest-drop/validate.ts";
import { reader } from "./zip-builder.ts";

/** A made-up module: a count of one kind. */
const tally = {
  id: "tally",
  version: 1,
  limits: { state: 100, act: 50, undo: 0 },
  setup: (raw: unknown) => ((raw as { sides?: unknown } | null)?.sides === 2 ? { sides: 2 } : null),
  load: (raw: unknown) => raw ?? null,
  act: () => null,
  start: () => ({ n: 0 }),
  apply: (s: unknown) => s,
};
const table = RULES as Record<string, unknown>;
beforeAll(() => {
  table.tally = tally;
});
afterAll(() => {
  delete table.tally;
});

const good = { bloop: 1, module: "tally", version: 1, setup: { sides: 2 }, saved: null };
const bytesOf = (file: unknown) => new TextEncoder().encode(JSON.stringify(file));

describe("the check on a module file", () => {
  // Break: a hand-made file gets in.
  it.each([
    ["a name every object has", { ...good, module: "constructor" }],
    ["a newer version", { ...good, version: 2 }],

    ["more than 16 KB", { ...good, saved: { pad: "x".repeat(17_000) } }],
  ])("refuses %s", async (_name, file) => {
    // A good file is taken and names its module, so no row passes by refusing all.
    expect(await validate(reader(bytesOf(good)), "bloop")).toEqual({ ok: true, type: "bloop", module: "tally" });
    expect((await validate(reader(bytesOf(file)), "bloop")).ok).toBe(false);
  });
});
