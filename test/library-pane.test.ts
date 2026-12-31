// What the pane, the information sheet and the large view read of an item, the parts that hold logic: what a file shows as,
// whether it opens large or saves, the rows of its information, and when a box's face has its size (the pane holds the old
// face and size until then). No page: a box's face is a stub. Project `node`.
import { expect, it, vi } from "vitest";

// core/ui.js listens on the window as it loads; the module is loaded by a built path (the test types have no DOM).
vi.stubGlobal("addEventListener", () => {});
const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/library/${name}.js`);
const { filesRefusedToast, walk } = await load("preflight");

const dropped = (name: string, size = 1) => new File([new Uint8Array(size)], name);
// biome-ignore lint/suspicious/noExplicitAny: the browser's entry type is structural
type Entry = any;
const fileEntry = (name: string): Entry => ({ isFile: true, name, file: (ok: (f: File) => void) => ok(dropped(name)) });
/** A folder whose reader gives one batch per call and then nothing, as a browser's does (about 100 a call). */
const dirEntry = (name: string, ...batches: Entry[][]): Entry => ({
  isDirectory: true,
  name,
  createReader() {
    let call = 0;
    return { readEntries: (ok: (e: Entry[]) => void) => ok(batches[call++] ?? []) };
  },
});

it("UP-14 a dropped folder's reader is read until empty, through nested folders, leaving dot files out", async () => {
  const tree = dirEntry(
    "folder",
    [fileEntry("a.pdf"), fileEntry(".DS_Store")],
    [dirEntry("folder", [fileEntry("b.pptx")]), fileEntry("c.png")],
    [fileEntry("d.mp4")],
  );
  const names = (await walk([tree, dropped("loose.pdf")])).map((f: { name: string }) => f.name);
  expect(names).toEqual(["a.pdf", "b.pptx", "c.png", "d.mp4", "loose.pdf"]);
});

it("UP-15 what is not added is told once: one file keeps its own toast, several make one counted toast", () => {
  const one = filesRefusedToast([{ name: "run.exe", code: "bad_type" }], 500);
  expect(one).toMatchObject({ title: "Unsupported File Type", body: "run.exe", tone: "error" });
  const refused = [
    { name: "a.zip", code: "bad_type" },
    { name: "b.exe", code: "bad_type" },
    { name: "c.pptx", code: "quota_exceeded" },
  ];
  const many = filesRefusedToast(refused, 500);
  // The count is the title and there is no line; each name and reason stays in the label for a screen reader.
  expect(many.title).toBe("3 Not Added");
  expect(many.body).toBe("");
  expect(many.label).toContain("a.zip, b.exe, c.pptx");
  expect(many.label).toContain("Unsupported File Type, Not Enough Space");
});
