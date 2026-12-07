// The file manager's menus and shortcuts list, the parts that hold logic: which entries a row's menu holds, and what the
// list reads from the commands table. No page. Project `node`.
import { describe, expect, it } from "vitest";
import { commandFor, perform, register } from "../public/js/library/commands.js";
import { initialState, store } from "../public/js/library/files-state.js";
import { shortcuts } from "../public/js/library/keys.js";
import { rowEntries } from "../public/js/library/menu-entries.js";
import "../public/js/library/pending.js";
import "../public/js/library/pick.js";
import type { Item } from "../public/js/library/tree.js";

// The sidebar registers Search when it mounts; the list reads it from the table like any other.
register([{ id: "find", label: "Search", keys: [{ key: "/" }, { key: "k", mod: true }], when: () => true, run() {} }]);

describe("the shortcuts list", () => {
  const rows = (mac: boolean) => new Map(shortcuts(mac).flat());

  it("reads each row's keys from its commands, as the platform writes them", () => {
    expect(rows(true).get("Open")).toBe("⌘O or ⌘↓");
    expect(rows(false).get("Open")).toBe("Enter or Ctrl+O");
    expect(rows(true).get("Rename")).toBe("↩ or F2");
    expect(rows(false).get("Rename")).toBe("F2");
    expect(rows(true).get("Go Up a Folder")).toBe("⌘↑");
    expect(rows(false).get("Go Up a Folder")).toBe("Alt+↑");
    expect(rows(true).get("Up and Down")).toBe("↑ ↓");
    expect(rows(true).get("Copy, Paste")).toBe("⌘C ⌘V");
    expect(rows(true).get("Move to Trash")).toBe("⌘⌫");
    expect(rows(false).get("Move to Trash")).toBe("Delete");
    expect(rows(true).get("Clear Selection")).toBe("Esc");
  });

  it("groups the rows as the item menu does, and names what has no chord in words", () => {
    const groups = shortcuts(true);
    expect(groups.map((g) => g.length)).toEqual([3, 2, 3, 2, 2, 2, 2, 1, 1]);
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
    store.set({ ...initialState(), sel: new Set(["a"]) });
    register([
      { id: "row-only", label: "Row Only", keys: [{ key: "F9" }], when: (_s, arg) => arg !== undefined, run() {} },
    ]);
    const f9 = { key: "F9", code: "F9", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
    expect(commandFor(f9 as KeyboardEvent, store.get(), false)).toBeUndefined();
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

  it("a folder has no Open (it opens by its row); a failed file offers Retry and Get Help instead", () => {
    expect(entries({ paneOn: false }, item({ isFolder: true }))).not.toContain("open");
    expect(entries({ paneOn: false }, item({ status: "failed" })).slice(0, 3)).toEqual(["retry", "support", "-"]);
  });

  it("an item shown away from its folder (Recents, a search, a type) can be shown in it", () => {
    expect(entries({ view: "recents" }, item())).toContain("reveal");
    expect(entries({ found: ["a"] }, item())).toContain("reveal");
    expect(entries({ view: "files", folder: "f" }, item({ parent: "g" }))).toContain("reveal");
    expect(entries({ view: "files", folder: "f" }, item({ parent: "f" }))).not.toContain("reveal");
  });

  it("several items: only what acts on all of them", () => {
    expect(entries({}, undefined)).toEqual(["copy", "move", "folder-with", "download", "-", "trash"]);
  });

  it("Trash: Restore, Delete Now, and Open where the file shows", () => {
    expect(entries({ view: "trash" }, item())).toEqual(["open", "-", "restore", "-", "delete-now"]);
    expect(entries({ view: "trash" }, item({ isFolder: true }))).toEqual(["restore", "-", "delete-now"]);
  });

  it("the phone starts with Select until it is ticking", () => {
    expect(entries({}, item(), true).slice(0, 2)).toEqual(["select", "-"]);
    expect(entries({ selmode: true }, item(), true)[0]).not.toBe("select");
  });
});
