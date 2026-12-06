// What /library does with files before the upload engine: the folder walk, what is refused and told as a group, and the
// quota checked before any byte moves (public/js/library/intake.js). Project `node`: intake has no DOM at import.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fileProblem, kindOf, PHONE_EXTS } from "../public/js/core/drop.js";
import { thumbShelf } from "../public/js/core/thumb-shelf.js";
import { groupByFolder, refusedToast, screen, walk } from "../public/js/library/intake.js";
import { range } from "../public/js/library/range.js";
import { FORMATS } from "../src/worker/seams/guest-drop/formats.ts";

const file = (name: string, size = 1) => new File([new Uint8Array(size)], name);
// biome-ignore lint/suspicious/noExplicitAny: the browser's entry type is structural
type Entry = any;
const fileEntry = (name: string): Entry => ({ isFile: true, name, file: (ok: (f: File) => void) => ok(file(name)) });
/** A folder whose reader gives one batch per call and then nothing, as a browser's does (about 100 a call). */
const folder = (name: string, ...batches: Entry[][]): Entry => ({
  isDirectory: true,
  name,
  createReader() {
    let call = 0;
    return { readEntries: (ok: (e: Entry[]) => void) => ok(batches[call++] ?? []) };
  },
});

it("UP-14 a dropped folder's reader is read until empty, through nested folders, leaving dot files out", async () => {
  const tree = folder(
    "folder",
    [fileEntry("a.pdf"), fileEntry(".DS_Store")],
    [folder("folder", [fileEntry("b.pptx")]), fileEntry("c.png")],
    [fileEntry("d.mp4")],
  );
  const names = (await walk([tree, file("loose.pdf")])).map((f) => f.name);
  expect(names).toEqual(["a.pdf", "b.pptx", "c.png", "d.mp4", "loose.pdf"]);
});

describe("LIB-02 the quota is checked before any byte leaves", () => {
  const room = { accept: ".pdf,.pptx,.mp4", free: 100, maxFileBytes: 60 };

  it("hands out the space left in order: the files that fit go, the rest are refused", () => {
    const { take, refused } = screen(
      [file("a.pdf", 50), file("b.pdf", 40), file("c.pdf", 30), file("d.pdf", 10)],
      room,
    );
    expect(take.map((f) => f.name)).toEqual(["a.pdf", "b.pdf", "d.pdf"]);
    expect(refused).toEqual([{ name: "c.pdf", code: "quota_exceeded" }]);
  });

  it.each([
    ["a type bloop does not take", file("run.exe", 1), "bad_type"],
    ["a file over the size cap", file("big.mp4", 61), "too_large"],
    ["the extension in any case", file("LOUD.PDF", 1), ""],
    ["a type in the table that the picker's list leaves out", file("memo.docx", 1), "bad_type"],
    ["a file with nothing in it", file("blank.pdf", 0), "empty"],
  ])("%s", (_name, f, code) => {
    expect(screen([f], room).refused.map((r) => r.code)).toEqual(code ? [code] : []);
  });
});

describe("DROP-02 the phone refuses what a guest cannot send, before it sends", () => {
  it.each([
    ["a type the table has but a guest may not send", "photo.gif", 5, "type"],
    ["a type no table has", "run.exe", 5, "type"],
    ["a name with no extension", "README", 5, "type"],
    ["an empty file", "a.pdf", 0, "empty"],
    ["a file over the cap", "a.pdf", 101, "large"],
    ["a file at the cap", "a.pdf", 100, null],
    ["a HEIC still, which the phone turns into a JPEG", "IMG_1.HEIC", 5, null],
  ])("%s", (_name, name, size, why) => {
    expect(fileProblem({ name, size }, { maxBytes: 100, types: PHONE_EXTS })).toBe(why);
  });

  it.each([
    ["IMG_1.HEIC", "photo"],
    ["a.jpeg", "photo"],
    ["a.mov", "video"],
    ["a.pptx", "file"],
    ["a.gif", null],
  ])("%s is %s to the phone", (name, kind) => {
    expect(kindOf(name)).toBe(kind);
  });
});

// No threat row names a leaked object URL: a leak holds memory, it exposes nothing.
describe("local previews: every object URL is let go", () => {
  const shelf = (urls: string[]) => thumbShelf(async () => urls.shift() ?? null);

  it("a preview dropped by any of its keys is revoked once, and its other keys go with it", async () => {
    const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const previews = shelf(["blob:one"]);
    expect(await previews.show("local:1", file("a.png"))).toBe("blob:one");
    previews.alias("local:1", "upload-9", "file-9");
    expect(previews.get("file-9")).toBe("blob:one");
    previews.drop("upload-9");
    expect(revoked.mock.calls).toEqual([["blob:one"]]);
    expect(previews.get("local:1")).toBeNull();
    revoked.mockRestore();
  });

  it("a preview that finishes after its key was dropped is revoked at once and never shown", async () => {
    const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    let finish = (_url: string | null) => {};
    const previews = thumbShelf(
      () =>
        new Promise((ok) => {
          finish = ok;
        }),
    );
    const made = previews.show("local:2", file("b.png"));
    await new Promise((ok) => setTimeout(ok));
    previews.drop("local:2");
    finish("blob:late");
    expect(await made).toBeNull();
    expect(revoked.mock.calls).toEqual([["blob:late"]]);
    revoked.mockRestore();
  });

  it("every preview still held is revoked when the page hides", async () => {
    const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    let hide = () => {};
    vi.stubGlobal("addEventListener", (_type: string, fn: () => void) => {
      hide = fn;
    });
    const previews = shelf(["blob:a", "blob:b"]);
    await previews.show("a", file("a.png"));
    await previews.show("b", file("b.png"));
    hide();
    expect(revoked.mock.calls.map(([url]) => url).sort()).toEqual(["blob:a", "blob:b"]);
    vi.unstubAllGlobals();
    revoked.mockRestore();
  });
});

describe("FX-2 a dropped or picked folder keeps its shape under the open folder, within the depth cap", () => {
  const named = (relative: string) =>
    Object.defineProperty(file(relative.split("/").at(-1) ?? ""), "webkitRelativePath", { value: relative });
  const shaped = async (sources: Parameters<typeof walk>[0], room: number) =>
    [...groupByFolder(await walk(sources), room)].map(([key, files]) => [key, files.map((f) => f.name)]);
  const picked = () => [named("Top/sub/a.pdf"), named("Top/b.pdf"), file("loose.pdf")];

  it.each([
    [8, { "Top/sub": ["a.pdf"], Top: ["b.pdf"], "": ["loose.pdf"] }],
    [1, { Top: ["a.pdf", "b.pdf"], "": ["loose.pdf"] }],
    [0, { "": ["a.pdf", "b.pdf", "loose.pdf"] }],
  ])("picked files with paths, room %s", async (room, expected) => {
    expect(await shaped(picked(), room)).toEqual(Object.entries(expected));
  });

  it("a dropped folder gives the same paths as a picked one", async () => {
    const tree = folder("Top", [fileEntry("a.pdf"), folder("sub", [fileEntry("b.pdf")])]);
    expect(await shaped([tree], 8)).toEqual([
      ["Top", ["a.pdf"]],
      ["Top/sub", ["b.pdf"]],
    ]);
  });
});

it.each([
  ["b", "d", ["b", "c", "d"]],
  ["d", "b", ["b", "c", "d"]],
  [null, "c", ["c"]],
  ["gone", "c", ["c"]],
])("FX-8 Shift-click selects every row between the anchor %s and the click %s", (anchor, to, expected) => {
  expect(range(["a", "b", "c", "d", "e"], anchor, to)).toEqual(expected);
});

it("UP-15 what is not added is told once: one file keeps its own toast, several make one counted toast", () => {
  const one = refusedToast([{ name: "run.exe", code: "bad_type" }], 500);
  expect(one).toMatchObject({ title: "This File Type Isn't Supported", error: true });
  const refused = [
    { name: "a.zip", code: "bad_type" },
    { name: "b.exe", code: "bad_type" },
    { name: "c.pptx", code: "quota_exceeded" },
  ];
  const many = refusedToast(refused, 500);
  expect(many.title).toBe("3 Files Not Added");
  expect(many.label).toContain("a.zip, b.exe, c.pptx");
  expect(many.body).toBe("This File Type Isn't Supported, Not Enough Space");
});

it("the picker accepts exactly every format the validators know", () => {
  const html = readFileSync(join(import.meta.dirname, "..", "public", "library.html"), "utf8");
  const accept = /id="pick"[^>]*accept="([^"]+)"/.exec(html)?.[1]?.split(",") ?? [];
  expect(accept.sort()).toEqual(
    Object.keys(FORMATS)
      .map((t) => `.${t}`)
      .sort(),
  );
});
