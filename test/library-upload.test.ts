// What /library does with files before the upload engine: the folder walk, what is refused and told as a group, and the
// quota checked before any byte moves (public/js/library/preflight.js). Project `node`: preflight has no DOM.
import { describe, expect, it } from "vitest";
import { fileProblem, kindOf, mediaOf } from "../public/js/core/drop.js";
import { ACCEPT, groupByFolder, refusedToast, screen, walk } from "../public/js/library/preflight.js";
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

describe("DROP-02 the phone refuses what the format table does not name, before it sends", () => {
  it.each([
    ["a type the table has, beyond the picker's old six", "memo.docx", 5, null],
    ["a type no table has", "run.exe", 5, "type"],
    ["a name with no extension", "README", 5, "type"],
    ["an empty file", "a.pdf", 0, "empty"],
    ["a file over the cap", "a.pdf", 101, "large"],
    ["a file at the cap", "a.pdf", 100, null],
    ["a HEIC still, which the phone turns into a JPEG", "IMG_1.HEIC", 5, null],
  ])("%s", (_name, name, size, why) => {
    expect(fileProblem({ name, size }, { maxBytes: 100 })).toBe(why);
  });

  it.each([
    ["IMG_1.HEIC", "photo"],
    ["a.jpeg", "photo"],
    ["a.mov", "video"],
    ["a.pptx", "file"],
    ["a.docx", "file"],
    ["a.exe", null],
  ])("%s is %s to the phone", (name, kind) => {
    expect(kindOf(name)).toBe(kind);
  });

  it.each([
    ["a.jpeg", "image"],
    ["a.MOV", "video"],
    ["a.pptx", null],
    ["README", null],
  ])("%s is %s media", (name, media) => {
    expect(mediaOf(name)).toBe(media);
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
  expect(one).toMatchObject({ title: "This File Type Isn't Supported", tone: "error" });
  const refused = [
    { name: "a.zip", code: "bad_type" },
    { name: "b.exe", code: "bad_type" },
    { name: "c.pptx", code: "quota_exceeded" },
  ];
  const many = refusedToast(refused, 500);
  // The event is the title, the count the line; each name and reason stays in the label for a screen reader.
  expect(many.title).toBe("Not Added");
  expect(many.body).toBe("3 files");
  expect(many.label).toContain("a.zip, b.exe, c.pptx");
  expect(many.label).toContain("This File Type Isn't Supported, Not Enough Space");
});

it("the picker accepts exactly every format the validators know", () => {
  expect(ACCEPT.split(",").sort()).toEqual(
    Object.keys(FORMATS)
      .map((t) => `.${t}`)
      .sort(),
  );
});
