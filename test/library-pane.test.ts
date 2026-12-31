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

// Break: a deck open while it converts keeps its shimmer for good once its pages are there (a session's phone, the Library).
it("the large view draws an open item again when its status changes, and not at every other render", async () => {
  const node = () => ({
    dataset: {} as Record<string, string>,
    style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => "" },
    classList: { add() {}, toggle() {} },
    face: [] as unknown[],
    append() {},
    setAttribute() {},
    addEventListener() {},
    removeAttribute() {},
    toggleAttribute() {},
    hasAttribute: () => true,
    querySelector: () => null,
    replaceChildren(...to: unknown[]) {
      this.face = to;
    },
  });
  vi.stubGlobal("document", { createElement: node });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "0" }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
    },
  );
  const parts = {
    "library/large-bar": { createBar: () => ({ top: node(), foot: node(), footApart: node(), show() {} }) },
    "library/large-rail": { createRail: () => ({ node: node(), card: node(), show() {} }) },
    "library/large-place": { createPlace: () => ({ placeBar() {}, stay() {}, travel() {} }) },
    "library/page-edge": { createPageEdge: () => ({ node: node(), reset() {}, off() {} }) },
    "library/media": { copyOf() {}, endFlips() {}, shotAt() {}, showPage() {} },
    "core/swipe": { swipe: () => ({}) },
    "core/placement": { fit: { add() {} } },
  };
  for (const [path, part] of Object.entries(parts)) vi.doMock(`../public/js/${path}.js`, () => part);
  try {
    const { createLargeView } = await load("large-view");
    let item = { id: "i1", status: "converting" };
    const view = createLargeView({
      frame: node(),
      source: {
        item: () => item,
        pages: () => (item.status === "ready" ? 6 : 0),
        page: () => 0,
        media: () => [{ of: item }],
        parts: () => ({}),
        rail: () => "none",
      },
    });
    const drawn = () => {
      view.render();
      return view.slideBox.face[0];
    };
    const first = drawn();
    expect(drawn()).toBe(first);
    item = { id: "i1", status: "ready" };
    expect(drawn()).toEqual({ of: item });
  } finally {
    for (const path of Object.keys(parts)) vi.doUnmock(`../public/js/${path}.js`);
  }
});
