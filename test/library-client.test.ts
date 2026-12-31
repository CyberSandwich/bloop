// The file manager's pure client modules: what the tree lists in each view and order, the store's keyed subscriptions, the
// command table, the shortcuts list and a row's menu, the chooser's tick rule, what the search finds, and the shared
// labels it reads. No page, no network. Project `node`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { perform } from "../public/js/library/commands.js";
import * as E from "../public/js/library/edits.js";
import { covered, withMarks, withoutMarks } from "../public/js/library/marks.js";
import { store as page } from "../public/js/library/state.js";
import "../public/js/library/pending.js";
import "../public/js/library/pick.js";
import "../public/js/library/present-picks.js";
import { leaves } from "../public/js/library/chosen.js";
import { build, listing, onPage, type Tree } from "../public/js/library/tree.js";
import { followed } from "../public/js/phone/followed.js";
import { file, folder, HOUR, NOW, wire } from "./library-fixtures.ts";

const DAY = 24 * HOUR;

const SORT = { key: "name", dir: 1 } as const;
const HOW = { sort: SORT, trashSort: { key: "days", dir: -1 }, open: new Set<string>() } as const;
const names = (tree: Tree, view: Parameters<typeof listing>[1], how: Parameters<typeof listing>[2] = HOW) =>
  listing(tree, view, how).map((n) => n.item.name);
const FILES = { name: "files", folder: null, group: null } as const;

describe("what the file manager lists", () => {
  it("keeps what is on the public page, at any depth, out of every private list, and the private files out of the page", () => {
    const tree = build(
      wire({
        // A folder says its space; what it holds is on the page with it, whatever its own row says.
        folders: [{ ...folder("in", "Shown"), space: "page" }, folder("own", "Docs")],
        files: [
          file("a", "private.pdf"),
          file("b", "public.pdf", { space: "page" }),
          file("c", "deep.pdf", { folderId: "in" }),
        ],
      }),
      NOW,
    );
    expect(names(tree, FILES)).toEqual(["Docs", "private.pdf"]);
    expect(names(tree, { name: "recents", folder: null, group: null })).toEqual(["private.pdf"]);
    expect(tree.all.map((i) => i.id).sort()).toEqual(["a", "own"]);
    expect(names(tree, { name: "files", folder: "page", group: null })).toEqual(["Shown", "public.pdf"]);
    expect(["in", "b", "c", "page", "own"].map((id) => onPage(tree, id))).toEqual([true, true, true, true, false]);
    // A write paints the same places: a move off the page's top, and the way back.
    const onTop = wire({ files: [file("b", "public.pdf", { space: "page" })] }) as unknown as Parameters<
      typeof E.moved
    >[0];
    const moved = E.moved(onTop, [{ id: "b", to: null, name: "public.pdf" }]);
    expect(build(moved, NOW).all.map((i) => i.id)).toEqual(["b"]);
    expect(E.movesBack(onTop, ["b"])[0]?.to).toBe("page");
  });
});

describe("what a folder's Preselect mark covers", () => {
  const tree = build(
    wire({
      folders: [folder("top", "Top"), folder("sub", "Sub", "top")],
      files: [
        file("a", "a.pdf", { folderId: "top" }),
        file("b", "b.pdf", { folderId: "sub" }),
        file("c", "c.pdf", { folderId: "sub" }),
        file("out", "out.pdf"),
      ],
    }),
    NOW,
  );
  const sorted = (ids: Iterable<string>) => [...ids].sort();

  it("goes to the rest one by one when a file deep inside is taken out", () => {
    expect(sorted(withoutMarks(tree, ["top"], ["b"]))).toEqual(["a", "c"]);
    expect(sorted(withoutMarks(tree, ["top"], ["sub"]))).toEqual(["a"]);
    // A mark on a folder is everything in it, and takes the place of the marks inside.
    const marks = withMarks(tree, ["b", "out"], ["top"]);
    expect(sorted(marks)).toEqual(["out", "top"]);
    expect(sorted(covered(tree, marks))).toEqual(["a", "b", "c", "out", "sub", "top"]);
    expect(sorted(withoutMarks(tree, marks, ["top"]))).toEqual(["out"]);
  });
});

const tree = build(
  wire({
    folders: [folder("a", "Archive"), folder("b", "Inner", "a")],
    files: [file("c", "z.pdf", { folderId: "a" }), file("d", "top.pdf"), file("e", "y.pdf", { folderId: "b" })],
  }),
  NOW,
);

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

  it("Select All adds this list's rows to the ticks carried from elsewhere, and Deselect All takes only these back", () => {
    fresh({ sel: new Set(["elsewhere"]), selmode: true });
    perform("select-all", undefined, host);
    expect(sel()).toEqual(["elsewhere", "a", "b", "e", "c", "d"]);
    perform("clear-selection", undefined, host);
    expect(sel()).toEqual(["elsewhere"]);
    expect(page.get().selmode).toBe(true);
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
  const fresh = (layout: string, selmode = true) =>
    page.set({
      tree: nest,
      chooser: true,
      selmode,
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
  afterEach(() => page.set({ chooser: false, selmode: false, sel: new Set(), peek: null }));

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
    // A phone's tap on a folder's picture ticks all inside it, and the next takes it all off again.
    fresh("phone");
    perform("pic", "A", host);
    expect(ticks()).toEqual(["A", "B", "a1", "b1", "r1"]);
    perform("pic", "A", host);
    expect(ticks()).toEqual(["r1"]);
  });

  // Break: only the picture ticks, so a click on a row's date does nothing one can see.
  it("wider a click anywhere on a row ticks and previews it; with Select off only its picture ticks", () => {
    fresh("wide");
    perform("row", "a1", host);
    expect(page.get()).toMatchObject({ peek: "a1", anchor: "a1" });
    expect(ticks()).toEqual(["a1", "r1"]);
    fresh("wide", false);
    perform("row", "a1", host);
    expect(page.get()).toMatchObject({ peek: "a1", anchor: "a1" });
    expect(ticks()).toEqual(["r1"]);
    perform("pic", "a1", host);
    expect(ticks()).toEqual(["a1", "r1"]);
    perform("pic", "r1", host);
    expect(ticks()).toEqual(["a1"]);
    expect(page.get().selmode).toBe(false);
  });

  it("the picture, Cmd and Shift tick without replacing the ticks", () => {
    fresh("wide");
    perform("pic", "r1", host);
    expect(ticks()).toEqual([]);
    perform("toggle", "A", host);
    expect(ticks()).toEqual(["A", "B", "a1", "b1"]);
    perform("range", "r1", host);
    expect(ticks()).toEqual(["A", "B", "a1", "b1", "r1"]);
    // The pane follows the row clicked last, however it was clicked.
    expect(page.get().peek).toBe("r1");
    perform("toggle", "b1", host);
    expect(ticks()).toEqual(["a1", "r1"]);
  });
});
