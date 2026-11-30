// What /library does with files before the upload engine: the folder walk, what is refused and told as a group, and the
// quota checked before any byte moves (public/js/library/intake.js). Project `node`: intake has no DOM at import.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { refusedToast, screen, walk } from "../public/js/library/intake.js";
import { FORMATS } from "../src/worker/seams/guest-drop/formats.ts";

const file = (name: string, size = 1) => new File([new Uint8Array(size)], name);
// biome-ignore lint/suspicious/noExplicitAny: the browser's entry type is structural
type Entry = any;
const fileEntry = (f: File): Entry => ({
  isFile: true,
  isDirectory: false,
  name: f.name,
  file: (ok: (f: File) => void) => ok(f),
});
/** A folder whose reader gives one batch per call and then nothing, as a browser's does (about 100 a call). */
const folder = (...batches: Entry[][]): Entry => ({
  isFile: false,
  isDirectory: true,
  name: "folder",
  createReader() {
    let call = 0;
    return { readEntries: (ok: (e: Entry[]) => void) => ok(batches[call++] ?? []) };
  },
});

describe("UP-14 a dropped folder gives every file inside it", () => {
  it("UP-14 reads the reader until it is empty, through nested folders, and leaves dot files out", async () => {
    const tree = folder(
      [fileEntry(file("a.pdf")), fileEntry(file(".DS_Store"))],
      [folder([fileEntry(file("b.pptx"))]), fileEntry(file("c.png"))],
      [fileEntry(file("d.mp4"))],
    );
    const names = (await walk([tree, file("loose.pdf")])).map((f) => f.name);
    expect(names).toEqual(["a.pdf", "b.pptx", "c.png", "d.mp4", "loose.pdf"]);
  });
});

const room = { accept: ".pdf,.pptx,.mp4", free: 100, maxFileBytes: 60 };

describe("LIB-02 the quota is checked before any byte leaves", () => {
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
  ])("%s", (_name, f, code) => {
    expect(screen([f], room).refused.map((r) => r.code)).toEqual(code ? [code] : []);
  });
});

describe("UP-15 what is not added is told once, as a group", () => {
  it("UP-15 one file keeps its own toast", () => {
    expect(refusedToast([{ name: "run.exe", code: "bad_type" }], 500)).toMatchObject({
      title: "This File Type Isn't Supported",
      error: true,
    });
  });

  it("UP-15 several make one counted toast, with every name in its accessible name", () => {
    const toast = refusedToast(
      [
        { name: "a.zip", code: "bad_type" },
        { name: "b.exe", code: "bad_type" },
        { name: "c.pptx", code: "quota_exceeded" },
      ],
      500,
    );
    expect(toast.title).toBe("3 Files Not Added");
    expect(toast.label).toContain("a.zip, b.exe, c.pptx");
    expect(toast.body).toBe("This File Type Isn't Supported, Not Enough Space");
  });
});

describe("the picker accepts exactly what the library can store", () => {
  it("lists every format the validators know, and .jpeg", () => {
    const html = readFileSync(join(import.meta.dirname, "..", "public", "library.html"), "utf8");
    const accept = /id="pick"[^>]*accept="([^"]+)"/.exec(html)?.[1]?.split(",") ?? [];
    expect([...accept].sort()).toEqual([...Object.keys(FORMATS), "jpeg"].map((t) => `.${t}`).sort());
  });
});
