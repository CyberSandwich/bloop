// The gate's refs check: a path missing from a tracked doc blocks, from the shared private internal/ it only warns. Project `node`.
import { describe, expect, it } from "vitest";
import { checkRefs } from "../tools/refs.mjs";

const world = (files: string[]) => ({
  known: files,
  top: new Set(["src", "public", "internal"]),
  onDisk: (p: string) => files.includes(p),
  lineCount: () => 10,
  venture: () => null,
});

describe("gate refs", () => {
  it("blocks a path a tracked doc cites that exists nowhere", () => {
    const { bad } = checkRefs([{ label: "CLAUDE.md", text: "see `src/gone.ts`" }], world(["src/here.ts"]));
    expect(bad).toEqual(["CLAUDE.md:1: no such path src/gone.ts"]);
  });

  it("only warns for the same path cited from internal/, which every worktree shares", () => {
    const { bad } = checkRefs([{ label: "internal/a.md", text: "see `src/gone.ts`", priv: true }], world([]));
    expect(bad).toEqual(["WARN internal/a.md:1: no such path src/gone.ts"]);
  });

  it("accepts a cited path that exists, and warns on a line past its end only from internal/", () => {
    const files = ["src/here.ts"];
    expect(checkRefs([{ label: "CLAUDE.md", text: "`src/here.ts:5`" }], world(files)).bad).toEqual([]);
    expect(checkRefs([{ label: "CLAUDE.md", text: "`src/here.ts:50`" }], world(files)).bad).toEqual([
      "CLAUDE.md:1: src/here.ts:50 is past the end of the file",
    ]);
    expect(checkRefs([{ label: "internal/a.md", text: "`src/here.ts:50`", priv: true }], world(files)).bad).toEqual([
      "WARN internal/a.md:1: src/here.ts:50 is past the end of the file",
    ]);
  });

  it("collects the seams the docs name", () => {
    const { seams } = checkRefs([{ label: "internal/a.md", text: "## Seam: pairing", priv: true }], world([]));
    expect([...seams]).toEqual([["pairing", "internal/a.md:1"]]);
  });
});
