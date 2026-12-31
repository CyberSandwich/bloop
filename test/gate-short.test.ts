// The gate's short run is for a change to content/ alone: anything else gets every step. Project `node`.
import { describe, expect, it } from "vitest";
import { contentOnly } from "../tools/short-gate.mjs";

const git =
  (changed: string[], untracked: string[] = [], ok = true) =>
  (args: string[]) => ({
    ok,
    out: (args[0] === "diff" ? changed : untracked).join("\n"),
  });

describe("gate short run", () => {
  it("takes content alone, and the full gate for one other file or a git that does not answer", () => {
    expect(contentOnly(git(["content/terms.md"], ["content/articles/new.md"]))).toBe(true);
    expect(contentOnly(git(["content/terms.md", "src/worker/pages.ts"]))).toBe(false);
    expect(contentOnly(git(["content/terms.md"], ["tools/new.mjs"]))).toBe(false);
    expect(contentOnly(git(["content/terms.md"], [], false))).toBe(false);
    expect(contentOnly(git([]))).toBe(false);
  });
});
