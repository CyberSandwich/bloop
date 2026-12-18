// The file manager's pure client modules: what the tree lists in each view and order, the store's keyed subscriptions, and
// the shared labels it reads. No page, no network. Project `node`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { layoutFor } from "../public/js/core/placement.js";
import { chordLabel } from "../public/js/library/chords.js";
import { commandFor, perform, register } from "../public/js/library/commands.js";
import { createStore, initialState, store as page } from "../public/js/library/state.js";
import "../public/js/library/keys.js";
import { group, palette } from "../public/js/core/kinds.js";
import "../public/js/library/pick.js";
import { build, listing, orderOf, RECENTS_MAX, type Tree } from "../public/js/library/tree.js";
import { whenLabel } from "../public/js/library/when.js";

const NOW = new Date(2026, 11, 2, 10, 40).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The large view's command, which the page's lazy region registers; a spy stands in for it. */
const stubLarge = () => {
  const large = vi.fn();
  register([{ id: "large", label: "", keys: [], when: () => true, run: large }]);
  return large;
};

type Wire = Parameters<typeof build>[0];
const file = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  ext: name.split(".").pop() ?? "",
  kind: "document",
  bytes: 1000,
  status: "ready",
  updatedAt: NOW - HOUR,
  selected: false,
  disabled: false,
  derived: { state: "ready" },
  ...extra,
});
const folder = (id: string, name: string, parentId: string | null = null) => ({
  id,
  parentId,
  name,
  createdAt: NOW - 5 * HOUR,
  updatedAt: NOW - 4 * HOUR,
});
const wire = (parts: { folders?: unknown[]; files?: unknown[]; trash?: Partial<Wire["trash"]> }) =>
  ({
    folders: parts.folders ?? [],
    files: parts.files ?? [],
    trash: { files: [], folders: [], ...parts.trash },
  }) as unknown as Wire;

const SORT = { key: "name", dir: 1 } as const;
const HOW = { sort: SORT, trashSort: { key: "days", dir: -1 }, open: new Set<string>() } as const;
const names = (tree: Tree, view: Parameters<typeof listing>[1], how: Parameters<typeof listing>[2] = HOW) =>
  listing(tree, view, how).map((n) => n.item.name);
const FILES = { name: "files", folder: null, group: null } as const;

describe("what the file manager lists", () => {
  it("lists folders first, then files, each in natural order (Week 2 before Week 10)", () => {
    const tree = build(
      wire({
        folders: [folder("a", "Week 10"), folder("b", "Week 2")],
        files: [file("c", "b.pdf"), file("d", "A.pdf"), file("e", "a10.pdf"), file("f", "a9.pdf")],
      }),
      NOW,
    );
    expect(names(tree, FILES)).toEqual(["Week 2", "Week 10", "A.pdf", "a9.pdf", "a10.pdf", "b.pdf"]);
  });

  it.each([
    [{ key: "size", dir: -1 }, ["Z", "big.pdf", "mid.pdf", "small.pdf"]],
    [{ key: "size", dir: 1 }, ["Z", "small.pdf", "mid.pdf", "big.pdf"]],
    [{ key: "mod", dir: -1 }, ["Z", "big.pdf", "small.pdf", "mid.pdf"]],
  ] as const)("sorted by %j the files run %j, a folder stays on top", (sort, expected) => {
    const tree = build(
      wire({
        folders: [folder("z", "Z")],
        files: [
          file("a", "small.pdf", { bytes: 1, updatedAt: NOW - 2 * DAY }),
          file("b", "big.pdf", { bytes: 9, updatedAt: NOW - DAY }),
          file("c", "mid.pdf", { bytes: 5, updatedAt: NOW - 3 * DAY }),
        ],
      }),
      NOW,
    );
    expect(names(tree, FILES, { ...HOW, sort })).toEqual(expected);
  });

  it("opens a folder in place: its rows follow it, one level down, in the same sort", () => {
    const tree = build(
      wire({
        folders: [folder("a", "Archive"), folder("b", "2025", "a")],
        files: [file("c", "z.pdf", { folderId: "a" }), file("d", "x.pdf", { folderId: "a" }), file("e", "top.pdf")],
      }),
      NOW,
    );
    const nodes = listing(tree, FILES, { ...HOW, open: new Set(["a"]) });
    expect(nodes.map((n) => [n.item.name, n.kids?.map((k) => k.item.name) ?? null])).toEqual([
      ["Archive", ["2025", "x.pdf", "z.pdf"]],
      ["top.pdf", null],
    ]);
  });

  it("a folder inside another folder is listed there and counted and sized by what it holds", () => {
    const tree = build(
      wire({
        folders: [folder("a", "Archive"), folder("b", "2025", "a")],
        files: [file("c", "z.pdf", { folderId: "a", bytes: 10 }), file("d", "x.pdf", { folderId: "b", bytes: 5 })],
      }),
      NOW,
    );
    const archive = tree.byId.get("a");
    expect([archive?.count, archive?.bytes]).toEqual([2, 15]);
    expect(names(tree, { name: "files", folder: "a", group: null })).toEqual(["2025", "z.pdf"]);
  });

  it("Trash lists its rows mixed, the most days left first, a folder as its one row with its count", () => {
    const tree = build(
      wire({
        trash: {
          files: [
            file("t1", "Old.pptx", { purgeAfter: NOW + 28 * DAY - HOUR }),
            file("t2", "pic.jpeg", { purgeAfter: NOW + 12 * DAY }),
          ],
          folders: [{ id: "t3", name: "Week 2", items: 4, purgeAfter: NOW + 3 * DAY }],
        } as never,
      }),
      NOW,
    );
    const rows = listing(tree, { name: "trash", folder: null, group: null }, HOW);
    expect(rows.map((n) => [n.item.name, n.item.days, n.item.count, n.kids])).toEqual([
      ["Old.pptx", 28, 0, null],
      ["pic.jpeg", 12, 0, null],
      ["Week 2", 3, 4, null],
    ]);
  });

  it("Recents lists files only, the ones used last first, at most 14", () => {
    const files = Array.from({ length: RECENTS_MAX + 6 }, (_, n) =>
      file(`f${n}`, `f${String(n).padStart(2, "0")}.pdf`, { updatedAt: NOW - (n + 1) * HOUR }),
    );
    const tree = build(wire({ folders: [folder("a", "Docs")], files }), NOW);
    const used = names(tree, { name: "recents", folder: null, group: null });
    expect(used).toHaveLength(RECENTS_MAX);
    expect(used.slice(0, 3)).toEqual(["f00.pdf", "f01.pdf", "f02.pdf"]);
  });

  it("opening or presenting a file counts as using it", () => {
    const tree = build(
      wire({
        files: [
          file("a", "a.pdf", { updatedAt: NOW - 3 * DAY }),
          file("b", "b.pdf", { updatedAt: NOW - 2 * DAY }),
          file("c", "c.pdf", { updatedAt: NOW - 4 * DAY, openedAt: NOW - HOUR }),
          file("d", "d.pdf", { updatedAt: NOW - 5 * DAY, lastPresentedAt: NOW - 2 * HOUR }),
        ],
      }),
      NOW,
    );
    expect(names(tree, { name: "recents", folder: null, group: null })).toEqual(["c.pdf", "d.pdf", "b.pdf", "a.pdf"]);
  });

  it("a type lists the files of that group in every folder", () => {
    const tree = build(
      wire({
        folders: [folder("a", "Archive")],
        files: [file("b", "deck.pptx"), file("c", "old.pptx", { folderId: "a" }), file("d", "note.docx")],
      }),
      NOW,
    );
    expect(names(tree, { name: "kind", folder: null, group: "presentations" })).toEqual(["deck.pptx", "old.pptx"]);
  });

  it("a refused upload is not listed", () => {
    const tree = build(wire({ files: [file("a", "a.pdf"), file("b", "b.pdf", { status: "refused" })] }), NOW);
    expect(names(tree, FILES)).toEqual(["a.pdf"]);
  });

  it.each([
    [{ status: "checking" }, "uploading"],
    [{ derived: { state: "preparing", done: 3, total: 10 } }, "converting"],
    [{ derived: { state: "failed" } }, "failed"],
    [{ disabled: true }, "failed"],
    [{}, "ready"],
  ])("a row with %j is %s", (extra, status) => {
    const tree = build(wire({ files: [file("a", "a.pdf", extra)] }), NOW);
    expect(tree.byId.get("a")?.status).toBe(status);
  });
});

describe("the store", () => {
  const settle = () => new Promise<void>((done) => queueMicrotask(done));

  it("runs a subscription once for any number of sets in one task, and only when a key it reads changed", async () => {
    const store = createStore(initialState());
    const ran: string[] = [];
    store.on(["view", "folder"], () => ran.push("where"));
    store.on(["sel"], () => ran.push("sel"));
    store.set({ view: "trash" });
    store.set({ folder: "f1" });
    store.set({ view: "trash" });
    await settle();
    expect(ran).toEqual(["where"]);
    store.set({ view: "trash" });
    await settle();
    expect(ran).toEqual(["where"]);
  });

  it("runs subscriptions in the order they subscribed, each seeing what an earlier one set, and once more for a key set in the pass", async () => {
    const store = createStore(initialState());
    const ran: string[] = [];
    store.on(["tree"], () => {
      ran.push("list");
      store.set({ focus: "a" });
    });
    store.on(["focus", "sel"], (s) => ran.push(`sel ${s.focus}`));
    store.set({ tree: {} as never, sel: new Set(["a"]) });
    await settle();
    expect(ran).toEqual(["list", "sel a", "sel a"]);
  });

  it("stops a region that never settles after a few passes", async () => {
    const store = createStore(initialState());
    let runs = 0;
    store.on(["now"], (s) => {
      runs++;
      store.set({ now: s.now + 1 });
    });
    store.set({ now: 1 });
    await settle();
    expect(runs).toBeLessThanOrEqual(8);
  });
});

describe("the shared owners the file manager reads", () => {
  it.each([
    ["Today, 8:51 PM", new Date(2026, 11, 3, 20, 51)],
    ["Today, 12:05 AM", new Date(2026, 11, 3, 0, 5)],
    ["Yesterday, 11:59 PM", new Date(2026, 11, 2, 23, 59)],
    ["Nov 30, 2026", new Date(2026, 10, 30, 9, 0)],
  ])("a list shows %s", (shown, then) => {
    const now = new Date(2026, 11, 3, 21, 0).getTime();
    const words = { today: (t: string) => `Today, ${t}`, yesterday: (t: string) => `Yesterday, ${t}` };
    expect(whenLabel(then.getTime(), now, words).replace(/\s/g, " ")).toBe(shown);
  });

  it.each([
    ["pptx", "presentations", "pptx"],
    ["pdf", "documents", "pdf"],
    ["txt", "documents", "docx"],
    ["csv", "spreadsheets", "xlsx"],
    ["heic", "images", "image"],
    ["mov", "videos", "video"],
    ["zip", "other", "any"],
    ["constructor", "other", "any"],
  ])("%s lists under %s in the %s palette", (ext, listed, colors) => {
    expect([group(ext), palette(ext)]).toEqual([listed, colors]);
  });

  it.each([
    [0, "phone"],
    [719.98, "phone"],
    [720, "float"],
    [979.9, "float"],
    [980, "wide"],
    [2560, "wide"],
  ])("a frame %s px wide draws the %s layout", (width, band) => {
    expect(layoutFor(width)).toBe(band);
  });
});

const tree = build(
  wire({
    folders: [folder("a", "Archive"), folder("b", "Inner", "a")],
    files: [file("c", "z.pdf", { folderId: "a" }), file("d", "top.pdf"), file("e", "y.pdf", { folderId: "b" })],
  }),
  NOW,
);

describe("the order of the rows in front", () => {
  const reading = (extra: Record<string, unknown> = {}) => ({
    tree,
    view: "files" as const,
    folder: null,
    group: null,
    sort: SORT,
    trashSort: HOW.trashSort,
    open: new Set<string>(),
    ...extra,
  });

  it.each([
    ["closed folders hide their rows", {}, ["a", "d"]],
    [
      "an open folder's rows follow it, its own folders' too once open",
      { open: new Set(["a", "b"]) },
      ["a", "b", "e", "c", "d"],
    ],
    ["a folder in front lists what it holds", { folder: "a" }, ["b", "c"]],
    ["no library yet lists nothing", { tree: null }, []],
  ])("%s", (_, extra, ids) => {
    expect(orderOf(reading(extra))).toEqual(ids);
  });

  it("hands back the same list while what it is made from is the same, and a new one when any of it changes", () => {
    const open = new Set(["a"]);
    const first = orderOf(reading({ open }));
    expect(orderOf(reading({ open }))).toBe(first);
    expect(orderOf(reading({ open: new Set(["a"]) }))).not.toBe(first);
    expect(orderOf(reading({ open, sort: { key: "name", dir: -1 } }))).not.toBe(first);
  });
});

describe("the command table", () => {
  const host = { load: vi.fn(), ready: Promise.resolve() };
  const key = (k: string, held: Partial<KeyboardEvent> = {}) =>
    ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...held }) as KeyboardEvent;

  it("runs a command a tap asks for only when its `when` holds for the state and the row it points at", () => {
    const run = vi.fn();
    register([{ id: "t-row", label: "", keys: [], when: (_s, arg) => arg === "x", run }]);
    perform("t-row", "y", host);
    perform("t-row", undefined, host);
    expect(run).not.toHaveBeenCalled();
    perform("t-row", "x", host);
    expect(run).toHaveBeenCalledWith("x", host);
  });

  it("does nothing for an id no region has registered, and runs it once the region registers it", () => {
    const run = vi.fn();
    perform("t-lazy", undefined, host);
    register([{ id: "t-lazy", label: "", keys: [], when: () => true, run }]);
    perform("t-lazy", undefined, host);
    expect(run).toHaveBeenCalledOnce();
  });

  it.each([
    ["Cmd+Shift+Z on a Mac", true, key("Z", { metaKey: true, shiftKey: true }), "t-chord"],
    ["Ctrl+Shift+Z elsewhere", false, key("z", { ctrlKey: true, shiftKey: true }), "t-chord"],
    ["Cmd+Z without Shift", true, key("z", { metaKey: true }), undefined],
    ["Cmd+Shift+Alt+Z", true, key("Z", { metaKey: true, shiftKey: true, altKey: true }), undefined],
    ["Alt+Q on a Mac, which types an oe", true, key("œ", { altKey: true, code: "KeyQ" }), "t-alt"],
    ["Alt on another key", true, key("œ", { altKey: true, code: "KeyO" }), undefined],
    ["Q alone", true, key("q"), undefined],
  ])("%s", (_, mac, event, id) => {
    register([
      { id: "t-chord", label: "", keys: [{ key: "z", mod: true, shift: true }], when: () => true, run: () => {} },
      { id: "t-alt", label: "", keys: [{ key: "q", alt: true }], when: () => true, run: () => {} },
    ]);
    expect(commandFor(event, initialState(), mac)?.id).toBe(id);
  });

  it("selects every row in front once, and applies again only while a row is unselected", () => {
    page.set({ tree, view: "files", folder: null, group: null, sel: new Set(), open: new Set() });
    perform("select-all", undefined, host);
    expect([...page.get().sel]).toEqual(orderOf(page.get()));
    expect(page.get().multi).toBe(true);
    page.set({ sel: new Set(["a"]) });
    perform("select-all", undefined, host);
    expect(page.get().sel.size).toBe(2);
  });

  it("opens the file a double tap points at, in the large view, even with nothing selected", () => {
    const large = stubLarge();
    page.set({ tree, view: "files", folder: null, sel: new Set() });
    perform("open", "d", host);
    expect(large).toHaveBeenCalledWith("d", host);
    expect([...page.get().sel]).toEqual([]);
  });
});

describe("selecting by tap", () => {
  const host = { load: vi.fn(), ready: Promise.resolve() };
  /** The page showing the whole tree open, nothing selected: rows a, b, e, c, d. */
  const fresh = (extra: Record<string, unknown> = {}) =>
    page.set({
      tree,
      view: "files",
      folder: null,
      group: null,
      open: new Set(["a", "b"]),
      sel: new Set(),
      anchor: null,
      focus: null,
      multi: false,
      selmode: false,
      layout: "wide",
      loading: false,
      now: NOW + 30 * DAY,
      q: "",
      found: null,
      ...extra,
    });
  const sel = () => [...page.get().sel];
  const key = (k: string) =>
    ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }) as KeyboardEvent;

  it("a click selects the one row and a click on another moves the selection", () => {
    fresh();
    perform("row", "d", host);
    perform("row", "c", host);
    expect(sel()).toEqual(["c"]);
    expect(page.get()).toMatchObject({ anchor: "c", focus: "c", multi: false });
  });

  it("Cmd or Ctrl click adds a row and takes it away again, and the next click on a row starts over only when not picking", () => {
    fresh();
    perform("row", "d", host);
    perform("toggle", "c", host);
    expect(sel()).toEqual(["d", "c"]);
    expect(page.get().multi).toBe(true);
    perform("row", "e", host);
    expect(sel()).toEqual(["d", "c", "e"]);
    perform("toggle", "c", host);
    perform("toggle", "d", host);
    expect(sel()).toEqual(["e"]);
  });

  it.each([
    ["down the list", "a", "c", ["a", "b", "e", "c"]],
    ["up the list", "d", "b", ["b", "e", "c", "d"]],
    ["to the anchor itself", "e", "e", ["e"]],
  ])("Shift click reaches %s from the anchor and keeps it", (_, from, to, ids) => {
    fresh();
    perform("row", from, host);
    perform("range", to, host);
    expect(sel()).toEqual(ids);
    expect(page.get()).toMatchObject({ anchor: from, focus: to, multi: true });
  });

  it("Shift click with no anchor is a plain click", () => {
    fresh();
    perform("range", "c", host);
    expect(sel()).toEqual(["c"]);
  });

  it("Shift click on the phone, which has no Shift, is a plain tap: it opens the file", () => {
    const large = stubLarge();
    fresh({ anchor: "a", layout: "phone" });
    perform("range", "c", host);
    expect(large).toHaveBeenCalledWith("c", host);
    expect(sel()).toEqual([]);
  });

  it("an anchor no longer in the list reaches only the row", () => {
    fresh({ anchor: "gone" });
    perform("range", "c", host);
    expect(sel()).toEqual(["c"]);
  });

  it("a tick starts a pick: the row alone at first, the next join it, the first of a folder opens it instead", () => {
    fresh({ open: new Set() });
    perform("pic", "a", host);
    expect([[...page.get().open], sel()]).toEqual([["a"], []]);
    perform("pic", "d", host);
    expect([sel(), page.get().multi]).toEqual([["d"], true]);
    perform("pic", "a", host);
    expect(sel()).toEqual(["d", "a"]);
  });

  it("a tick on a plainly selected row ticks it rather than letting it go", () => {
    fresh();
    perform("row", "d", host);
    perform("pic", "c", host);
    expect(sel()).toEqual(["c"]);
    expect(page.get().multi).toBe(true);
  });

  it("select mode ticks without a modifier, and a phone's tick starts it", () => {
    fresh();
    perform("select", undefined, host);
    perform("row", "d", host);
    perform("row", "c", host);
    expect([page.get().selmode, sel()]).toEqual([true, ["d", "c"]]);
    fresh({ layout: "phone" });
    perform("pic", "d", host);
    expect([page.get().selmode, sel()]).toEqual([true, ["d"]]);
  });

  it("select mode needs a row to select", () => {
    fresh({ tree: build(wire({}), NOW) });
    perform("select", undefined, host);
    expect(page.get().selmode).toBe(false);
  });

  it("a phone's tap on a file outside select mode opens it in the large view", () => {
    const large = stubLarge();
    fresh({ layout: "phone" });
    perform("row", "d", host);
    expect(large).toHaveBeenCalledWith("d", host);
    expect(sel()).toEqual([]);
  });

  it("Select All adds this list's rows to the ticks carried from elsewhere, and Deselect All takes only these back", () => {
    fresh({ sel: new Set(["elsewhere"]), selmode: true });
    perform("select-all", undefined, host);
    expect(sel()).toEqual(["elsewhere", "a", "b", "e", "c", "d"]);
    perform("clear-selection", undefined, host);
    expect(sel()).toEqual(["elsewhere"]);
    expect(page.get().selmode).toBe(true);
  });

  it("Esc, or Done, lets the selection and select mode go, and gives way to the floating sidebar", () => {
    fresh({ sel: new Set(["a", "d"]), multi: true, selmode: true, layout: "float", sideOpen: true });
    expect(commandFor(key("Escape"), page.get(), false)?.id).toBe("side-close");
    page.set({ sideOpen: false });
    expect(commandFor(key("Escape"), page.get(), false)?.id).toBe("done");
    perform("done", undefined, host);
    expect([sel(), page.get().multi, page.get().selmode]).toEqual([[], false, false]);
    expect(commandFor(key("Escape"), page.get(), false)).toBeUndefined();
  });

  it("a folder in the results opens as itself, ending the search", () => {
    vi.stubGlobal("history", { pushState: vi.fn() });
    vi.stubGlobal("location", { href: "https://bloop.test/files" });
    vi.stubGlobal("scrollTo", vi.fn());
    fresh({ q: "arch", found: ["a"], open: new Set(), view: "recents" });
    perform("toggle-open", "a", host);
    expect(page.get()).toMatchObject({ view: "files", folder: "a", q: "", found: null });
    expect(page.get().open.size).toBe(0);
    vi.unstubAllGlobals();
  });

  it("once search is mounted the finds follow the query and the library, and the rows in front are the finds", async () => {
    const { mountSearch } = await import("../public/js/library/search.js");
    fresh();
    mountSearch(page);
    page.set({ q: "top" });
    await vi.waitFor(() => expect(page.get().found).toEqual(["d"]));
    expect(orderOf(page.get())).toEqual(["d"]);
    page.set({ q: "" });
    await vi.waitFor(() => expect(page.get().found).toBeNull());
    expect(orderOf(page.get())).toEqual(["a", "b", "e", "c", "d"]);
  });
});

describe("a tap in another page's file chooser", () => {
  const host = { load: vi.fn(), ready: Promise.resolve() };
  /** Folder A holds a1 and folder B, which holds b1; r1 sits at the top, ticked. */
  const nest = build(
    wire({
      folders: [folder("A", "A"), folder("B", "B", "A")],
      files: [file("r1", "r1.pdf"), file("a1", "a1.pdf", { folderId: "A" }), file("b1", "b1.pdf", { folderId: "B" })],
    }),
    NOW,
  );
  const fresh = (layout: string) =>
    page.set({
      tree: nest,
      chooser: true,
      layout,
      view: "files",
      folder: null,
      group: null,
      open: new Set(),
      sel: new Set(["r1"]),
      anchor: null,
      focus: null,
      peek: null,
      loading: false,
      q: "",
      found: null,
    });
  const ticks = () => [...page.get().sel].sort();
  afterEach(() => page.set({ chooser: false, sel: new Set(), peek: null }));

  it("on the phone a tap ticks a file and opens a folder in place; the folder's picture ticks all inside it", () => {
    fresh("phone");
    perform("row", "a1", host);
    perform("row", "A", host);
    expect(ticks()).toEqual(["a1", "r1"]);
    expect([...page.get().open]).toEqual(["A"]);
    perform("pic", "A", host);
    expect(ticks()).toEqual(["A", "B", "a1", "b1", "r1"]);
  });

  it("wider a click previews and keeps the ticks; the picture, Cmd and Shift tick without replacing them", () => {
    fresh("wide");
    perform("row", "a1", host);
    expect(page.get()).toMatchObject({ peek: "a1", anchor: "a1" });
    expect(ticks()).toEqual(["r1"]);
    perform("pic", "r1", host);
    expect(ticks()).toEqual([]);
    perform("toggle", "A", host);
    expect(ticks()).toEqual(["A", "B", "a1", "b1"]);
    perform("range", "r1", host);
    expect(ticks()).toEqual(["A", "B", "a1", "b1", "r1"]);
    perform("toggle", "b1", host);
    expect(ticks()).toEqual(["a1", "r1"]);
  });

  it("opening a folder opens it in place, never moving into it or recording an address", () => {
    fresh("wide");
    const push = vi.fn();
    vi.stubGlobal("history", { pushState: push });
    perform("open", "A", host);
    vi.unstubAllGlobals();
    expect(page.get()).toMatchObject({ view: "files", folder: null });
    expect([...page.get().open]).toEqual(["A"]);
    expect(push).not.toHaveBeenCalled();
  });
});

describe("how a chord reads in a tooltip", () => {
  it.each([
    ["the sidebar on a Mac", { key: "s", mod: true, alt: true }, true, "⌥⌘S"],
    ["the sidebar elsewhere", { key: "b", mod: true }, false, "Ctrl+B"],
    ["New Folder on a Mac", { key: "n", shift: true }, true, "⇧N"],
    ["New Folder elsewhere", { key: "n", shift: true }, false, "Shift+N"],
    ["Trash on a Mac", { key: "Backspace", mod: true }, true, "⌘⌫"],
    ["Escape", { key: "Escape" }, false, "Esc"],
    ["Go Up elsewhere", { key: "ArrowUp", alt: true }, false, "Alt+↑"],
  ])("%s", (_, chord, mac, label) => {
    expect(chordLabel(chord, mac)).toBe(label);
  });
});
