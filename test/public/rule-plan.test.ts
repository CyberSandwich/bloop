// The public rule with links alone open, which names no file format: it must still find a file by its key. The plan is
// asked here, since test/query-plan.ts watches only statements run from src/. Run by vitest.public.config.ts.
import { expect, it } from "vitest";
import { ITEM_FROM, isPublic, mayShow } from "../../src/worker/public/rule.ts";
import { d1 } from "../harness.ts";

it("with links alone open, the rule reads no large table whole", async () => {
  for (const rule of [mayShow, isPublic]) {
    const plan = await d1(`EXPLAIN QUERY PLAN SELECT i.id FROM ${ITEM_FROM} WHERE ${rule(["link"])}`);
    // `f` is the library file or link the rule looks up, `u` its owner.
    expect(plan.map((row) => row.detail).filter((detail) => /^SCAN [fu]\b/.test(String(detail)))).toEqual([]);
  }
});
