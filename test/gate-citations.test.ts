// The gate's citations check reads comments only: a .md name in string data is not a citation. Project `node`.
import { describe, expect, it } from "vitest";
import { citedDocs } from "../tools/citations.mjs";

describe("gate citations", () => {
  it("does not read a .md file name held in a string or template literal", () => {
    expect(citedDocs("const row = ['w4m', `Plan.md`, 'Notes.md', 'a/b.md'];")).toEqual([]);
  });

  it("reads a name cited in a line, block or HTML comment", () => {
    expect(citedDocs("const a = 1; // see internal/design.md\n/* and plan.md\n * more */\n<!-- docs/x.md -->")).toEqual(
      ["internal/design.md", "plan.md", "docs/x.md"],
    );
  });

  it("reads a citation that follows string data on the same line", () => {
    expect(citedDocs("const row = 'Notes.md'; // broken-ref.md")).toEqual(["broken-ref.md"]);
  });
});
