// The file manager's pure client modules: what the tree lists in each view and order, the store's keyed subscriptions, the
// command table, the shortcuts list and a row's menu, the chooser's tick rule, what the search finds, and the shared
// labels it reads. No page, no network. Project `node`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { group, palette } from "../public/js/core/kinds.js";
import { layoutFor } from "../public/js/core/placement.js";
import { chordLabel } from "../public/js/library/chords.js";
import { commandFor, perform, register } from "../public/js/library/commands.js";
import { listen } from "../public/js/library/dispatch.js";
import { shortcuts } from "../public/js/library/keys.js";
import { rowEntries } from "../public/js/library/menu-entries.js";
import { shareable } from "../public/js/library/pending.js";
import { isMac } from "../public/js/library/platform.js";
import { dateWords, rank } from "../public/js/library/search.js";
import { createStore, initialState, store as page, searchAbove } from "../public/js/library/state.js";
import "../public/js/library/pending.js";
import "../public/js/library/pick.js";
import { build, type Item, leaves, listing, orderOf, type Tree } from "../public/js/library/tree.js";
import { whenOf } from "../public/js/library/when.js";
import { followed } from "../public/js/phone/followed.js";
import { file, folder, HOUR, NOW, wire } from "./library-fixtures.ts";

const DAY = 24 * HOUR;

/** The large view's command, which the page's lazy region registers; a spy stands in for it. */
const stubLarge = () => {
  const large = vi.fn();
  register([{ id: "large", label: "", keys: [], when: () => true, run: large }]);
  return large;
};

// The sidebar registers Search when it mounts; the list reads it from the table like any other.
register([{ id: "find", label: "Search", keys: [{ key: "/" }, { key: "k", mod: true }], when: () => true, run() {} }]);

describe("a key typed alone", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("acts only while the focus is in the list; with Command or Control, from anywhere but over a dialog other than the large view", async () => {
    const heard: Record<string, (e: unknown) => void> = {};
    class Target {
      constructor(readonly at: string) {}
      closest(selector: string) {
        return selector.split(", ").includes(this.at) ? this : null;
      }
    }
    vi.stubGlobal("Element", Target);
    let open: string[] = [];
    vi.stubGlobal("document", {
      addEventListener: (type: string, run: (e: unknown) => void) => (heard[type] = run),
      querySelectorAll: () => open.map((name) => ({ matches: (selector: string) => selector === name })),
    });
    vi.stubGlobal("getSelection", () => null);
    const run = vi.fn();
    const keys = [{ key: "~" }, { key: "~", mod: true }, { key: "Escape" }];
    // The table is shared: past this test the stand-in answers no key.
    let listening = true;
    register([{ id: "t-key", label: "", keys, when: () => listening, run }]);
    const host = { load() {}, ready: Promise.resolve() };
    listen(host, { history: false });
    await host.ready;
    const press = (at: string, mod = false, key = "~") =>
      heard.keydown?.({
        key,
        target: new Target(at),
        metaKey: mod && isMac,
        ctrlKey: mod && !isMac,
        altKey: false,
        shiftKey: false,
        preventDefault() {},
      });
    press("body");
    expect(run).not.toHaveBeenCalled();
    press("#list");
    press("body", true);
    expect(run).toHaveBeenCalledTimes(2);
    for (const [dialogs, runs] of [
      [[".fm-dialog"], 0],
      [[".fm-large"], 1],
      [[".fm-large", ".fm-dialog"], 0],
    ] as const) {
      open = [...dialogs];
      run.mockClear();
      press("body", true);
      expect(run, dialogs.join()).toHaveBeenCalledTimes(runs);
    }
    // Escape is the large view's own: it closes it.
    open = [".fm-large"];
    run.mockClear();
    press("body", false, "Escape");
    expect(run).not.toHaveBeenCalled();
    open = [];
    press("body", false, "Escape");
    expect(run).toHaveBeenCalledTimes(1);
    // A film in focus keeps the keys that play it, not the chords.
    run.mockClear();
    press("video", false, "Escape");
    expect(run).not.toHaveBeenCalled();
    press("video", true);
    listening = false;
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("the shortcuts list", () => {
  const rows = (mac: boolean) => new Map(shortcuts(mac).flat());

  it("reads each row's keys from its commands, as the platform writes them", () => {
    expect(rows(true).get("Open")).toBe("⌘O or ⌘↓");
    expect(rows(false).get("Open")).toBe("Enter or Ctrl+O");
    expect(rows(true).get("Jump to a Name")).toBe("Type Its Name");
  });

  it("leaves a row out when none of its commands has a chord on the platform", () => {
    expect(rows(true).has("Sidebar")).toBe(true);
    register([
      { id: "side", label: "Sidebar", keys: [{ key: "b", mod: true, only: "other" }], when: () => true, run() {} },
    ]);
    expect(rows(true).has("Sidebar")).toBe(false);
    expect(rows(false).get("Sidebar")).toBe("Ctrl+B");
  });

  it("does not let a menu-only command answer a key", () => {
    page.set({ ...initialState(), sel: new Set(["a"]) });
    register([
      { id: "row-only", label: "Row Only", keys: [{ key: "F9" }], when: (_s, arg) => arg !== undefined, run() {} },
    ]);
    const f9 = { key: "F9", code: "F9", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
    expect(commandFor(f9 as KeyboardEvent, page.get(), false)).toBeUndefined();
    expect(() => perform("row-only", undefined, { load() {}, ready: Promise.resolve() })).not.toThrow();
  });
});

const item = (extra: Partial<Item> = {}) =>
  ({
    id: "a",
    name: "a.pptx",
    parent: null,
    isFolder: false,
    ext: "pptx",
    status: "ready",
    pages: 3,
    ...extra,
  }) as Item;
const entries = (s: Partial<ReturnType<typeof initialState>>, one: Item | undefined, phone = false) =>
  rowEntries({ s: { ...initialState(), ...s }, phone, one });

describe("what a row's menu holds", () => {
  it("a file bloop shows: open, its name and details, pins, then where its copies go and Trash alone", () => {
    expect(entries({ paneOn: false }, item())).toEqual([
      "open",
      "-",
      "rename",
      "info",
      "share",
      "pin",
      "unpin",
      "-",
      "copy",
      "move",
      "folder-with",
      "download",
      "-",
      "trash",
    ]);
  });

  it("leaves Get Info to the pane where the pane is showing the selection", () => {
    expect(entries({ paneOn: true, sel: new Set(["a"]) }, item())).not.toContain("info");
    expect(entries({ paneOn: true, sel: new Set(["a"]) }, item(), true)).toContain("info");
  });

  it("an item shown away from its folder (Recents, a search, a type) can be shown in it", () => {
    expect(entries({ view: "recents" }, item())).toContain("reveal");
    expect(entries({ found: ["a"] }, item())).toContain("reveal");
    expect(entries({ view: "files", folder: "f" }, item({ parent: "g" }))).toContain("reveal");
    expect(entries({ view: "files", folder: "f" }, item({ parent: "f" }))).not.toContain("reveal");
  });

  // The target, its state and what the menu holds (the first `n` entries when given, else all).
  it.each([
    [
      "a folder has no Open: it opens by its row",
      { paneOn: false },
      item({ isFolder: true }),
      false,
      ["-", "rename", "info", "share", "pin", "unpin", "-", "copy", "move", "folder-with", "download", "-", "trash"],
    ],
    [
      "a failed file offers Retry and Get Help",
      { paneOn: false },
      item({ status: "failed" }),
      false,
      ["retry", "support", "-"],
      3,
    ],
    [
      "several items: only what acts on all of them",
      {},
      undefined,
      false,
      ["copy", "move", "folder-with", "download", "-", "trash"],
    ],
    [
      "Trash holds a file: Restore, Delete Now, and Open",
      { view: "trash" },
      item(),
      false,
      ["open", "-", "restore", "-", "delete-now"],
    ],
    [
      "Trash holds a folder: no Open",
      { view: "trash" },
      item({ isFolder: true }),
      false,
      ["restore", "-", "delete-now"],
    ],
    ["the phone starts with Select until it is ticking", {}, item(), true, ["select", "-"], 2],
    ["a phone already ticking starts with the item", { selmode: true }, item(), true, ["open"], 1],
  ] as [string, Partial<ReturnType<typeof initialState>>, Item | undefined, boolean, string[], number?][])(
    "%s",
    (_, state, one, phone, want, n) => {
      expect(entries(state, one, phone).slice(0, n)).toEqual(want);
    },
  );
});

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
    const files = Array.from({ length: 20 }, (_, n) =>
      file(`f${n}`, `f${String(n).padStart(2, "0")}.pdf`, { updatedAt: NOW - (n + 1) * HOUR }),
    );
    const tree = build(wire({ folders: [folder("a", "Docs")], files }), NOW);
    const used = names(tree, { name: "recents", folder: null, group: null });
    expect(used).toHaveLength(14);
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
    ["Today, 20:51", new Date(2026, 11, 3, 20, 51)],
    ["Today, 00:05", new Date(2026, 11, 3, 0, 5)],
    ["Yesterday, 23:59", new Date(2026, 11, 2, 23, 59)],
    ["Nov 30, 2026", new Date(2026, 10, 30, 9, 0)],
  ])("a list shows %s", (shown, then) => {
    const now = new Date(2026, 11, 3, 21, 0).getTime();
    expect(whenOf(then.getTime(), now).replace(/\s/g, " ")).toBe(shown);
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

  // The page, the taps in order, the rows left selected, whether select mode is on and the file the large view opened.
  it.each([
    [
      "a click selects the one row and a click on another moves the selection",
      {},
      [
        ["row", "d"],
        ["row", "c"],
      ],
      ["c"],
      false,
      undefined,
    ],
    ["Shift click with no anchor is a plain click", {}, [["range", "c"]], ["c"], false, undefined],
    [
      "an anchor no longer in the list reaches only the row",
      { anchor: "gone" },
      [["range", "c"]],
      ["c"],
      false,
      undefined,
    ],
    [
      "Shift click on the phone, which has no Shift, is a plain tap: it opens the file",
      { anchor: "a", layout: "phone" },
      [["range", "c"]],
      [],
      false,
      "c",
    ],
    [
      "a phone's tap on a file outside select mode opens it in the large view",
      { layout: "phone" },
      [["row", "d"]],
      [],
      false,
      "d",
    ],
    [
      "select mode needs a row to select",
      { tree: build(wire({}), NOW) },
      [["select", undefined]],
      [],
      false,
      undefined,
    ],
  ] as [string, Record<string, unknown>, [string, string | undefined][], string[], boolean, string | undefined][])(
    "%s",
    (_, start, taps, selected, selmode, opened) => {
      const large = stubLarge();
      fresh(start);
      for (const [id, row] of taps) perform(id, row, host);
      expect([sel(), page.get().selmode, large.mock.calls[0]?.[0]]).toEqual([selected, selmode, opened]);
    },
  );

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
  ])("FX-8 Shift click reaches %s from the anchor and keeps it", (_, from, to, ids) => {
    fresh();
    perform("row", from, host);
    perform("range", to, host);
    expect(sel()).toEqual(ids);
    expect(page.get()).toMatchObject({ anchor: from, focus: to, multi: true });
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

  it("a search stays in sight: above the list wherever no sidebar shows it", () => {
    const above = (extra: Partial<ReturnType<typeof initialState>>) =>
      searchAbove({ ...initialState(), q: "arch", ...extra });
    expect(above({ layout: "float", sideOpen: true })).toBe(false);
    expect(above({ layout: "float", sideOpen: false })).toBe(true);
    expect(above({ layout: "wide" })).toBe(false);
    expect(above({ layout: "wide", sideHidden: true })).toBe(true);
    expect(above({ layout: "wide", chooser: true })).toBe(true);
    expect(above({ layout: "float", q: "" })).toBe(false);
    expect(above({ layout: "float", q: "", pull: true })).toBe(true);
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
    // A ticked folder's picture takes everything inside it off again.
    perform("pic", "A", host);
    expect(ticks()).toEqual(["r1"]);
  });

  it("sends files only, in the library's order", () => {
    expect(leaves(nest, new Set(["A", "B", "b1", "r1"]))).toEqual(["r1", "b1"]);
  });

  // Break: a Word file still being converted can be ticked, and is sent.
  it("a tick stays off a file no screen can show yet, and on a deck whose slides are being made", () => {
    const derived = { state: "preparing" };
    const files = [file("d", "d.docx", { derived }), file("p", "p.pptx", { derived }), file("f", "f.pdf")];
    expect([...followed(build(wire({ files }), NOW), new Set(["d", "p", "f"])).sel]).toEqual(["p", "f"]);
  });

  it("a folder follows its files, a failed one aside, and what is sent stays", () => {
    const some = build(
      wire({
        folders: [folder("A", "A")],
        files: [
          file("a1", "a1.pdf", { folderId: "A" }),
          file("a2", "a2.pdf", { folderId: "A" }),
          file("a3", "a3.pdf", { folderId: "A", derived: { state: "failed" } }),
        ],
      }),
      NOW,
    );
    const part = followed(some, new Set(["A", "a1"]));
    expect([[...part.sel], [...part.some]]).toEqual([["a1"], ["A"]]);
    const all = followed(some, new Set(["a1", "a2"]));
    expect([[...all.sel].sort(), [...all.some]]).toEqual([["A", "a1", "a2"], []]);
    expect(leaves(some, all.sel)).toEqual(["a1", "a2"]);
    // Nothing to change: the same set, so the store stays still.
    expect(followed(some, all.sel).sel).toBe(all.sel);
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

/** A library of these files: `[id, name, modified]`. */
type Row = [string, string, number];
const library = (rows: Row[]) =>
  build(wire({ files: rows.map(([id, name, updatedAt]) => file(id, name, { updatedAt })) }), NOW);
const find = (rows: Row[], query: string, pins: string[] = [], now = NOW) => rank(library(rows), query, now, pins);
const at = (y: number, m: number, d: number, h = 14) => new Date(y, m - 1, d, h, 0).getTime();

describe("which names a typed word finds", () => {
  const rows: Row[] = [
    ["start", "Lectures Notes.docx", NOW - 3 * HOUR],
    ["exact", "Lecture 4 - Markets.pptx", NOW - 5 * HOUR],
    ["other", "Budget 2027.xlsx", NOW - 2 * HOUR],
    ["inside", "Prelecture Reading.pdf", NOW - HOUR],
  ];

  it.each([
    ["a whole word over a start over inside a word", "lecture", ["exact", "start", "inside"]],
    ["one typo, newest first among equals", "lectre", ["start", "exact"]],
    ["accents and case", "LÉCTURE", ["exact", "start", "inside"]],
    ["letters in order from a word's start, in the name only", "mkts", ["exact"]],
    ["nothing", "zebra", []],
    ["a short word only as typed", "lx", []],
  ])("%s: %s", (_, query, ids) => {
    expect(find(rows, query)).toEqual(ids);
  });

  it("needs every typed word to match, the words together in order ranking highest", () => {
    const named: Row[] = [
      ["apart", "4 Markets Lecture.pptx", NOW - HOUR],
      ["together", "Lecture 4 - Markets.pptx", NOW - 9 * HOUR],
      ["wrong", "Lecture 5 - Trade.pptx", NOW - 2 * HOUR],
    ];
    expect(find(named, "lecture 4")).toEqual(["together", "apart"]);
  });

  it.each([
    ["4", ["four"]],
    ["5", ["five"]],
    ["2026", ["four", "five"]],
  ])("a number %s matches only as typed, never a file changed at that hour", (query, ids) => {
    const numbered: Row[] = [
      ["four", "Lecture 4.pdf", at(2026, 11, 20, 4)],
      ["five", "Lecture 5.pdf", at(2026, 11, 20, 4)],
    ];
    expect(find(numbered, query)).toEqual(ids);
  });

  it("lists equal matches newest modified first, not in library order", () => {
    const tied: Row[] = [
      ["old", "Plan.pdf", NOW - 9 * HOUR],
      ["new", "Plan.docx", NOW - HOUR],
    ];
    expect(find(tied, "plan")).toEqual(["new", "old"]);
  });
});

describe("what a type is called", () => {
  const rows: Row[] = [
    ["photo", "Holiday.jpg", NOW - HOUR],
    ["clip", "Interview.mov", NOW - 2 * HOUR],
    ["doc", "Essay.docx", NOW - 3 * HOUR],
    ["deck", "Seminar.pptx", NOW - 4 * HOUR],
  ];

  it.each([
    ["photo", ["photo"]],
    ["pics", ["photo"]],
    ["jpg", ["photo"]],
    ["vids", ["clip"]],
    ["slideshow", ["deck"]],
    ["essay", ["doc"]],
    ["doc", ["doc"]],
  ])("%s finds %j: an everyday name whole, as a start or as a plural, never loosely", (query, ids) => {
    expect(find(rows, query)).toEqual(ids);
  });

  it("finds a pinned item by 'pinned'", () => {
    expect(find(rows, "pinned", ["deck"])).toEqual(["deck"]);
  });
});

describe("the words a file is dated by", () => {
  it.each([
    [at(2026, 11, 10), "november", true],
    [at(2026, 11, 9), "monday", true],
    [at(2026, 11, 15), "weekend", true],
    [at(2026, 11, 10), "autumn", true],
    [at(2026, 11, 10), "fall", true],
    [at(2026, 11, 10, 9), "morning", true],
    [at(2026, 11, 10, 15), "afternoon", true],
    [at(2026, 11, 10, 19), "evening", true],
    [at(2026, 11, 10, 23), "night", true],
    [at(2026, 12, 1), "thismonth", true],
    [at(2026, 11, 25), "lastmonth", true],
    [at(2026, 11, 30), "thisweek", true],
    [at(2026, 11, 23), "lastweek", true],
    [at(2026, 3, 5), "thisyear", true],
    [at(2025, 3, 5), "lastyear", true],
    [at(2026, 11, 28), "recent", true],
    [at(2026, 11, 28), "recently", true],
    [at(2026, 10, 25), "thisweek", false],
    [at(2026, 11, 1), "thisweek", false],
    [at(2026, 11, 10), "recent", false],
    [at(2025, 3, 5), "thisyear", false],
  ])("the date words of %s: %s is carried: %s", (ms, word, carried) => {
    expect(dateWords(ms, NOW).includes(word)).toBe(carried);
  });

  it("finds a file by its date words, a two-word term whole or, where the file lacks it, as words", () => {
    const rows: Row[] = [
      ["thisMonth", "Report.pdf", at(2026, 12, 1)],
      ["lastMonth", "Summary.pdf", at(2026, 11, 20)],
      ["party", "New Year Party.pdf", at(2025, 5, 5)],
      ["summerFile", "Beach.pdf", at(2026, 7, 4)],
    ];
    expect(find(rows, "this month")).toEqual(["thisMonth"]);
    expect(find(rows, "last month")).toEqual(["lastMonth"]);
    expect(find(rows, "new year")).toEqual(["party"]);
    // A date word is never forgiven a typo ("summary" is a name, not the season); a name is, so "summer" finds both.
    expect(find(rows, "summer")).toEqual(["summerFile", "lastMonth"]);
    expect(find(rows, "summary")).toEqual(["lastMonth"]);
  });
});

describe("holidays, computed for each year", () => {
  /** The ids a holiday word finds among files modified on `days` ("month/day" each) of `year`, as "month-day". */
  const found = (query: string, year: number, days: string) =>
    find(
      days.split(" ").map((day): Row => {
        const [m, d] = day.split("/").map(Number) as [number, number];
        return [`${m}-${d}`, `${m}-${d}.pdf`, at(year, m, d)];
      }),
      query,
      [],
      at(2027, 12, 1),
    ).sort();

  // Easter runs from Good Friday to Easter Monday, Thanksgiving is the fourth Thursday of November (US).
  it.each([
    ["christmas", 2026, "12/17 12/18 12/25 12/31 11/25", "12-18 12-25 12-31"],
    ["xmas", 2025, "12/24 12/25 1/25", "12-24 12-25"],
    ["new year", 2025, "12/30 12/31", "12-31"],
    ["new year", 2026, "1/1 1/2 1/3", "1-1 1-2"],
    ["halloween", 2025, "10/30 10/31 11/1", "10-31"],
    ["valentine", 2026, "2/13 2/14", "2-14"],
    ["valentines", 2026, "2/14 2/15", "2-14"],
    ["easter", 2024, "3/28 3/29 3/30 3/31 4/1 4/2", "3-29 3-30 3-31 4-1"],
    ["easter", 2025, "4/17 4/18 4/20 4/21 4/22", "4-18 4-20 4-21"],
    ["easter", 2026, "4/2 4/3 4/5 4/6 4/7", "4-3 4-5 4-6"],
    ["easter", 2027, "3/25 3/26 3/28 3/29 3/30", "3-26 3-28 3-29"],
    ["easter", 2038, "4/22 4/23 4/24 4/25 4/26 4/27", "4-23 4-24 4-25 4-26"],
    ["thanksgiving", 2025, "11/27 11/20 11/28", "11-27"],
    ["thanksgiving", 2026, "11/26 11/19 11/25", "11-26"],
    ["thanksgiving", 2027, "11/25 11/18 11/26", "11-25"],
  ])("%s in %s finds %s", (query, year, days, ids) => {
    expect(found(query, year, days)).toEqual(ids.split(" ").sort());
  });
});

it("Share shows only while public pages are on, for one thing visitors can be shown", () => {
  const deck = item();
  const rows = [deck, item({ id: "v", ext: "mp4", group: "videos" }), item({ id: "bad", status: "failed" })];
  const page = (switches: object) =>
    ({
      ...initialState(),
      answer: { switches },
      tree: { byId: new Map(rows.map((r) => [r.id, r])) },
    }) as unknown as ReturnType<typeof initialState>;
  expect(shareable(page({}), "a")).toBe(false);
  expect(shareable(page({ public: "on" }), "a")).toBe(true);
  expect(shareable(page({ public: "on" }), "v")).toBe(false);
  expect(shareable(page({ public: "on" }), "bad")).toBe(false);
  expect(shareable({ ...page({ public: "on" }), view: "trash" }, "a")).toBe(false);
  expect(shareable({ ...page({ public: "on" }), sel: new Set(["a", "v"]) }, undefined)).toBe(false);
});
