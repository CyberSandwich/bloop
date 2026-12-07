// What the pane, the information sheet and the large view read of an item, the parts that hold logic: what a file shows as,
// whether it opens large or saves, and the rows of its information. No page. Project `node`.
import { describe, expect, it } from "vitest";
import { infoRows } from "../public/js/library/info.js";
import { downloadable, sourceOf, viewable } from "../public/js/library/source.js";
import { build, type Item } from "../public/js/library/tree.js";

const NOW = Date.UTC(2026, 11, 2, 10, 40);
const HOUR = 3_600_000;

const wire = (id: string, name: string, extra: Record<string, unknown> = {}) => {
  const ext = name.split(".").pop() as string;
  return {
    id,
    name,
    ext,
    kind: "document",
    bytes: 2048,
    status: "ready",
    updatedAt: NOW - HOUR,
    selected: false,
    disabled: false,
    derived: { state: "ready" },
    ...extra,
  };
};

const tree = build(
  {
    folders: [
      { id: "wk", parentId: null, name: "Week 4", createdAt: NOW - 5 * HOUR, updatedAt: NOW - 2 * HOUR },
      { id: "sub", parentId: "wk", name: "Photos", createdAt: NOW - 5 * HOUR, updatedAt: NOW - 2 * HOUR },
    ],
    files: [
      wire("deck", "Lecture.pptx", {
        kind: "deck",
        bytes: 3 * 1024 * 1024,
        folderId: "wk",
        derived: { state: "ready", pages: 3 },
      }),
      wire("deck2", "Other.pptx", { kind: "deck", folderId: "wk", derived: { state: "ready", pages: 1 } }),
      wire("bare", "Unconverted.pptx", { kind: "deck" }),
      wire("md", "Plan.md", { folderId: "wk" }),
      wire("pic", "Photo.jpg", { kind: "image" }),
      wire("film", "Clip.mp4", { kind: "video" }),
      wire("heic", "Phone.heic", { kind: "image" }),
      wire("webm", "Interview.webm", { kind: "video" }),
      wire("bad", "Broken.pptx", { kind: "deck", derived: { state: "failed" } }),
      wire("up", "Going.pdf", { status: "checking" }),
    ],
    trash: { files: [], folders: [] },
  } as never,
  NOW,
);
const get = (id: string) => tree.byId.get(id) as Item;

describe("what a file shows as", () => {
  it("shows a converted deck as its pages, read from the rendition", () => {
    expect(sourceOf(get("deck"))).toEqual({ show: "pages", asset: "bundle", rels: [] });
  });

  it("shows text as itself, read from the original", () => {
    expect(sourceOf(get("md"))).toEqual({ show: "text", asset: "original", rels: [""] });
  });

  it("shows a picture or a film a browser plays as itself", () => {
    expect(sourceOf(get("pic"))).toEqual({ show: "image", asset: "original", rels: [""] });
    expect(sourceOf(get("film"))).toEqual({ show: "video", asset: "original", rels: [""] });
  });

  it("shows one it does not from its rendition, a film from its smallest first", () => {
    expect(sourceOf(get("heic"))).toEqual({ show: "image", asset: "bundle", rels: ["i/1920.jpg"] });
    expect(sourceOf(get("webm"))).toEqual({ show: "video", asset: "bundle", rels: ["m/0.mp4", "m/720.mp4"] });
  });

  it("shows nothing for a folder, a deck with no pages yet, or a failed file", () => {
    for (const id of ["wk", "bare", "bad"]) expect(sourceOf(get(id)).show).toBe("none");
  });

  it("opens large only what it shows", () => {
    expect(viewable(get("deck"))).toBe(true);
    expect(viewable(get("bare"))).toBe(false);
    expect(viewable(get("wk"))).toBe(false);
  });

  it("saves every file but one still uploading, and no folder", () => {
    expect(downloadable(get("deck"))).toBe(true);
    expect(downloadable(get("bad"))).toBe(true);
    expect(downloadable(get("up"))).toBe(false);
    expect(downloadable(get("wk"))).toBe(false);
  });
});

describe("the information rows", () => {
  const rows = (id: string) => new Map(infoRows(tree, get(id), NOW));

  it("names a folder's items and what they are, and its weight is everything below it", () => {
    const r = rows("wk");
    expect(r.get("Kind")).toBe("Folder");
    expect(r.get("Items")).toBe("4");
    expect(r.get("Contents")).toBe("2 Presentations, 1 Folder, 1 Document");
    expect(r.get("Where")).toBe("All Files");
  });

  it("says where a file is, by its folder", () => {
    expect(rows("deck").get("Where")).toBe("Week 4");
    expect(rows("pic").get("Where")).toBe("All Files");
  });

  it("counts a deck's slides and a document's pages, and leaves a row with nothing to say out", () => {
    expect(rows("deck").get("Slides")).toBe("3");
    expect(rows("deck").has("Pages")).toBe(false);
    expect(rows("bare").has("Slides")).toBe(false);
  });

  it("says Never for a deck or document not yet presented", () => {
    expect(rows("deck").get("Last Presented")).toBe("Never");
  });

  it("has no Last Presented for what is never put on a screen", () => {
    expect(rows("md").has("Last Presented")).toBe(false);
    expect(rows("pic").has("Last Presented")).toBe(false);
  });
});
