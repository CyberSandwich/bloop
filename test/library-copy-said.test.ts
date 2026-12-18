// A write's toast words: one item keeps its name as the line; several put the count in the title.
import { describe, expect, it } from "vitest";
import { W } from "../public/js/core/copy-library-writes.js";

describe("the words of a write on items", () => {
  const three = ["a", "b", "c"];
  it("one item: the event is the title and its name the line", () => {
    expect(W.said(W.movedToTrash, ["a.pdf"])).toEqual({ title: "Moved to Trash", body: "a.pdf" });
    expect(W.said(W.moved, ["a.pdf"], "Archive")).toEqual({ title: "Moved to Archive", body: "a.pdf" });
  });
  it("several: the count is in the title and there is no line", () => {
    expect(W.said(W.deleted, three)).toEqual({ title: "3 Items Deleted", body: "" });
    expect(W.said(W.copied, three, "Archive")).toEqual({ title: "3 Items Copied to Archive", body: "" });
  });
  it("several into a folder whose name would make a long title: the name is the line", () => {
    expect(W.said(W.moved, three, "Quarterly Planning 2026")).toEqual({
      title: "3 Items Moved",
      body: "Quarterly Planning 2026",
    });
  });
  it("one item into a long folder keeps the folder in the title", () => {
    expect(W.said(W.merged, ["a"], "Quarterly Planning 2026", "into").title).toBe(
      "Merged into Quarterly Planning 2026",
    );
  });
  it("what a refusal says is named only where every refusal agrees", () => {
    expect(W.unchangedWhy(["not_found", "not_found"])).toBe("Moved or deleted elsewhere");
    expect(W.unchangedWhy(["bad_request"])).toBe("Not allowed");
    expect(W.unchangedWhy(["not_found", "bad_request"])).toBe("");
    expect(W.unchangedWhy([])).toBe("");
  });
});
