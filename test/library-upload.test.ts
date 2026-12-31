// What the library page does with the upload engine's answers: a Keep Both given to the name clash answers the duplicate
// too. No DOM: the engine, the dialog, the toast and the list are stand-ins. Project `node`.
import { describe, expect, it, vi } from "vitest";
import { file, NOW } from "./library-fixtures.ts";

const { resolveClashes, engine } = vi.hoisted(() => {
  const engine = {
    say: (_batch: unknown) => {},
    add: vi.fn((files: unknown[]) => files.map((_, i) => i + 1)),
    keepBoth: vi.fn(),
    skip: vi.fn(),
  };
  return { resolveClashes: vi.fn(), engine };
});
vi.mock("../public/js/core/upload.js", () => ({
  createUploader: ({ onChange }: { onChange: (b: unknown) => void }) => {
    engine.say = onChange;
    return engine;
  },
}));
vi.mock("../public/js/core/toast.js", () => ({ solved: vi.fn(), toast: vi.fn() }));
vi.mock("../public/js/core/motion.js", () => ({
  crossfade: vi.fn(),
  fade: vi.fn(),
  glide: vi.fn(),
  timing: () => ({}),
}));
vi.mock("../public/js/core/ui.js", () => ({
  el: () => ({ addEventListener() {} }),
  byId: () => ({ addEventListener() {} }),
}));
vi.mock("../public/js/library/dialogs.js", () => ({ resolveClashes }));
vi.mock("../public/js/library/list.js", () => ({ move: { rows: () => {} }, paintUp: vi.fn() }));
vi.mock("../public/js/library/commands.js", () => ({ page: { host: { load() {} } }, register: vi.fn() }));

// The browser modules are loaded by a built path: the test project's types have no DOM, which they are written against.
const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/${name}.js`);
Object.assign(globalThis, {
  CSS: { escape: (s: string) => s },
  document: {
    visibilityState: "visible",
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  },
});
const { toast } = await load("core/toast");
const { build, orderOf } = await load("library/tree");
const { store, initialState } = await load("library/state");
const { start } = await load("library/upload");

const answer = {
  folders: [],
  files: [file("talk", "Talk.pdf")],
  trash: { count: 0, bytes: 0, files: [], folders: [] },
  quota: { limit: 1e9, used: 0, reserved: 0 },
  limits: { trashDays: 30, maxFileBytes: 1e8, folderDepth: 5, filesPerDay: 7 },
  switches: { uploads: "on" },
};

describe("a file added again", () => {
  // Fault: Keep Both was asked twice, the second time as a toast that, once missed, added nothing.
  it.each([
    ["answered Keep Both on its name", "Talk.pdf", 1, 0],
    ["whose name met nothing", "Other.pdf", 0, 1],
  ])("LIB-02 a duplicate of a file %s: the one question", async (_what, name, again, asked) => {
    const page = start({ engine: {}, post: async () => null });
    store.set({ ...initialState(), answer, tree: build(answer, NOW), now: NOW, loading: false });
    store.flush();
    resolveClashes.mockResolvedValue(new Map([["0", "keep"]]));
    engine.keepBoth.mockClear();
    toast.mockClear();
    await page.take([new File(["%PDF-1.4"], name, { type: "application/pdf" })], null);
    engine.say({ files: [{ id: 1, name, size: 8, fraction: 0, state: "duplicate" }], active: false });
    await Promise.resolve();
    expect(engine.keepBoth).toHaveBeenCalledTimes(again);
    expect(toast).toHaveBeenCalledTimes(asked);
  });
});

// Fault: a rename or a move during an upload folded the uploading rows shut, as the list it moved to was built without them.
it("a file on its way is in every list built, until the library lists it itself", () => {
  start({ engine: {}, post: async () => null });
  store.set({ ...initialState(), answer, tree: build(answer, NOW), now: NOW, loading: false });
  const listed = (wire: object) => orderOf({ ...store.get(), tree: build(wire, NOW) });
  engine.say({
    files: [{ id: 1, fileId: "new", name: "New.pdf", size: 8, loaded: 2, fraction: 0.2, state: "uploading" }],
    active: true,
  });
  expect(orderOf(store.get())).toEqual(["new", "talk"]);
  expect(listed({ ...answer, files: [file("talk", "Zed.pdf")] })).toEqual(["new", "talk"]);
  const landed = { ...answer, files: [...answer.files, file("new", "New.pdf")] };
  store.set({ answer: landed, tree: build(landed, NOW) });
  store.flush();
  expect([listed(landed), listed(answer)]).toEqual([["new", "talk"], ["talk"]]);
});
