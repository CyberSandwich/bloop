// The file manager's folder tick rule, as another page's file chooser keeps its ticks: a folder's tick covers all inside
// it, a tick taken away leaves no folder above it ticked, and only files are sent. Pure: no page, no network. Project `node`.
import { describe, expect, it } from "vitest";
import { build, closure, leaves, ticked } from "../public/js/library/tree.js";

const NOW = new Date(2026, 11, 2, 10, 40).getTime();
const file = (id: string, folderId: string | null = null) => ({
  id,
  name: `${id}.pdf`,
  ext: "pdf",
  kind: "document",
  bytes: 1000,
  status: "ready",
  updatedAt: NOW,
  derived: { state: "ready" },
  ...(folderId ? { folderId } : {}),
});
const folder = (id: string, parentId: string | null = null) => ({
  id,
  parentId,
  name: id,
  createdAt: NOW,
  updatedAt: NOW,
});
/** Folder A holds a1 and folder B, which holds b1; r1 sits at the top. */
const tree = build(
  {
    folders: [folder("A"), folder("B", "A")],
    files: [file("r1"), file("a1", "A"), file("b1", "B")],
    trash: { files: [], folders: [] },
  } as unknown as Parameters<typeof build>[0],
  NOW,
);
const sorted = (ids: Iterable<string>) => [...ids].sort();

describe("the chooser's folder tick rule", () => {
  it("a folder's closure is it and everything inside it, at any depth; a file's is itself", () => {
    expect(sorted(closure(tree, "A"))).toEqual(["A", "B", "a1", "b1"]);
    expect(closure(tree, "r1")).toEqual(["r1"]);
  });

  it("ticking a folder ticks all inside it; unticking a file unticks every folder above it", () => {
    const all = ticked(tree, new Set(["r1"]), "A");
    expect(sorted(all)).toEqual(["A", "B", "a1", "b1", "r1"]);
    expect(sorted(ticked(tree, all, "b1"))).toEqual(["a1", "r1"]);
    expect(sorted(ticked(tree, all, "B"))).toEqual(["a1", "r1"]);
    expect(sorted(ticked(tree, all, "A"))).toEqual(["r1"]);
  });

  it("sends files only, in the library's order", () => {
    expect(leaves(tree, new Set(["A", "B", "b1", "r1"]))).toEqual(["r1", "b1"]);
  });
});
