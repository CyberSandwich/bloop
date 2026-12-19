// the library's upload rows and the picture a preview shows: rows are keyed by file id (so the server's row replaces the local
// one without a swap), a file the page lost is a paused row, a picture shows its rendition once made while Download stays
// the original. Project `node`.
import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("addEventListener", () => {});
const { sourceOf } = await import("../public/js/library/source.js");
const { fileItem } = await import("../public/js/library/tree.js");
const { rowId, serverOwns, serviceToasts, upItem, withRows } = await import("../public/js/library/upload.js");
const { failLine } = await import("../public/js/library/detail.js");
const { failCode } = await import("../public/js/library/fix.js");

const wire = (name: string, derived: object, extra: object = {}) => ({
  id: "f1",
  name,
  ext: name.split(".").pop() as string,
  kind: "image",
  bytes: 1000,
  status: "ready",
  updatedAt: 1,
  selected: false,
  disabled: false,
  derived,
  ...extra,
});
const tree = (items: object[]) => {
  const all = items as { id: string; parent: string | null }[];
  return {
    all,
    kids: new Map([[null, all]]),
    trash: [],
    byId: new Map(all.map((i) => [i.id, i])),
  } as never;
};

describe("the picture a preview shows", () => {
  it.each([
    ["a JPEG with no rendition yet shows its original", "jpg", { state: "none" }, "original"],
    ["a JPEG once converted shows the 1920 rendition", "jpg", { state: "ready" }, "bundle"],
  ])("%s", (_, ext, derived, asset) => {
    const item = fileItem(wire(`Photo.${ext}`, derived) as never, 0);
    expect(item.status).toBe("ready");
    expect(sourceOf(item).asset).toBe(asset);
  });

  it("a converted picture's rendition is the 1920 image", () => {
    expect(sourceOf(fileItem(wire("Photo.png", { state: "ready" }) as never, 0)).rels).toEqual(["i/1920.jpg"]);
  });
});

describe("upload rows", () => {
  const row = (id: string, paused = false) =>
    upItem({ id, name: "Lecture 5.pptx", bytes: 50, parent: null, at: 1, paused });

  it("a row is keyed by the server's file id once the create answered, else the engine's own", () => {
    expect([rowId({ id: 3 } as never), rowId({ id: 3, fileId: "f9" } as never)]).toEqual(["up:3", "f9"]);
  });

  it("the library's own row for an id replaces the local one: no second row", () => {
    const server = fileItem(wire("Lecture 5.pptx", { state: "none" }) as never, 0);
    const merged = withRows(tree([server]), [row("f1"), row("up:2")]);
    expect(merged.all.map((i) => i.id)).toEqual(["f1", "up:2"]);
    expect(merged.byId.get("f1")).toBe(server);
  });

  it("a paused row the library also lists is the library's row, still paused, in the list and its folder", () => {
    const server = fileItem(wire("Lecture 5.pptx", { state: "none" }) as never, 0);
    const merged = withRows(tree([server]), [row("f1", true)]);
    expect(merged.all).toHaveLength(1);
    // Only a row no longer waiting for its file is handed to the library for good.
    expect([serverOwns(row("f1"), tree([server])), serverOwns(row("f1", true), tree([server]))]).toEqual([true, false]);
    expect([merged.byId.get("f1")?.paused, merged.kids.get(null)?.[0]?.paused, merged.byId.get("f1")?.name]).toEqual([
      true,
      true,
      "Lecture 5.pptx",
    ]);
  });

  it("a Replace's newcomer takes the old file's place: the two never stand side by side", () => {
    const old = fileItem(wire("Lecture 5.pptx", { state: "none" }) as never, 0);
    const merged = withRows(tree([old]), [row("up:2")], new Set(["f1"]));
    expect([merged.all.map((i) => i.id), merged.kids.get(null)?.map((i) => i.id)]).toEqual([["up:2"], ["up:2"]]);
  });

  it("a row whose folder the library does not hold lands at the top", () => {
    const inside = { ...row("up:2"), parent: "gone" };
    expect(withRows(tree([]), [inside]).all[0]?.parent).toBeNull();
  });

  it("a file the page lost is a paused row, uploading until chosen again", () => {
    expect([row("f1", true).paused, row("f1", true).status, row("f1").paused]).toEqual([true, "uploading", undefined]);
  });
});

describe("a failed file's card", () => {
  it.each([
    ["password", "Protected by a password"],
    ["unsupported", "Can't present this type"],
    ["start_failed", "Couldn't prepare it to present here"],
    ["service_down", "Something went wrong on our side"],
    ["", "Something went wrong on our side"],
  ])("code %s reads as its fix, a converter that failed to start as its own line, any other as ours", (code, line) => {
    expect(failLine({ code } as never)).toContain(line);
  });

  it("support is told the code the user was shown, or internal", () => {
    expect([failCode({ code: "password" } as never), failCode({ code: "weird" } as never)]).toEqual([
      "convert_password",
      "convert_internal",
    ]);
  });
});

describe("files the service refused are told once per kind", () => {
  const snap = (id: number, name: string, loaded: number) => ({ id, name, size: 10, loaded }) as never;
  it("sent in full: one Couldn't Prepare toast, the count, Retry asks again for every file", () => {
    const retried: number[] = [];
    const toasts = serviceToasts([snap(1, "a.pdf", 10), snap(2, "b.pdf", 10), snap(3, "c.pdf", 10)], (f) =>
      retried.push(f.id),
    );
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ title: "Couldn't Prepare", body: "3 files", tone: "error" });
    toasts[0]?.action?.run();
    expect(retried).toEqual([1, 2, 3]);
  });
  it("one file is named; bytes not stored is a separate Couldn't Upload toast", () => {
    const toasts = serviceToasts([snap(1, "a.pdf", 10), snap(2, "b.pdf", 4)], () => {});
    expect(toasts.map((t) => [t.title, t.body, t.named])).toEqual([
      ["Couldn't Prepare", "a.pdf", true],
      ["Couldn't Upload", "b.pdf", true],
    ]);
  });
});
