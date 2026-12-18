// The file manager's menus: a row's (its ⋯, a right-click, a long press on the phone), the free room's (the add menu), the
// phone bar's More, Sort By, the header's columns and the path's folded folders. Each item is a command from the table: its name and key are
// the command's, it is shown when the command applies to what the menu is about (`when`), and it runs through `perform`.
// The menu itself is core/menu.js (a popover at the pointer) or its phone form, a sheet (core/menu-sheet.js).
/** @import {State} from "./state.js" */
/** @import {Command, Host} from "./commands.js" */
/** @import {Item} from "./tree.js" */
/** @import {MenuItem} from "../core/menu.js" */
import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { openMenu } from "../core/menu.js";
import { openSheetMenu } from "../core/menu-sheet.js";
import { playerOf } from "../shared/links.js";
import { keyLabel } from "./chords.js";
import { CHROME_ICONS } from "./chrome-icons.js";
import { COLUMN_CHOICES, movable, moved, placed, savedName, swapped, toggled } from "./col-order.js";
import { commandById, perform, pressOf, register, select } from "./commands.js";
import { GLYPHS } from "./glyph.js";
import { rowEntries } from "./menu-entries.js";
import { MENU_ICONS } from "./menu-icons.js";
import { savePrefs } from "./prefs.js";
import { warm } from "./regions.js";
import { initialState, picking, store } from "./state.js";
import { isLink } from "./tree.js";
import "./pending.js";

const ICONS = { ...GLYPHS, ...CHROME_ICONS, ...MENU_ICONS };
/** The glyph leading each column in the columns menu. */
const COLUMN_GLYPH = /** @type {Record<string, keyof typeof ICONS>} */ ({
  mod: "calendar-clock",
  created: "calendar-plus",
  presented: "presentation",
  size: "hard-drive",
  kind: "shapes",
  slides: "gallery-horizontal-end",
});
/** What each command's item draws. */
const ICON_OF = /** @type {Record<string, keyof typeof ICONS>} */ ({
  open: "maximize",
  "open-tab": "arrow-up-right",
  retry: "rotate-ccw",
  support: "mail",
  reveal: "folder-search",
  rename: "pencil",
  info: "info",
  pin: "pin",
  unpin: "pin",
  copy: "copy",
  move: "folder-input",
  "folder-with": "folder-plus",
  download: "download",
  trash: "trash-2",
  restore: "rotate-ccw",
  "delete-now": "trash-2",
  select: "square-check",
  "sort-menu": "arrow-up-down",
  "new-folder": "folder-plus",
  "add-link": "link",
  upload: "upload",
});

/** The gap under a button its menu opens at. */
const BELOW = 4;

/** @type {Host} */
let host = { load() {}, ready: Promise.resolve() };

/**
 * What a menu is about, read once as it opens.
 * @typedef {{s: State, ids: string[], arg: string | undefined, phone: boolean, one: Item | undefined}} Ctx
 */

/**
 * The menu's items for the command ids: those that apply, each as the command names it.
 * @param {readonly string[]} entries @param {Ctx} c @returns {(MenuItem | "-")[]}
 */
function itemsFor(entries, { s, ids, arg, phone, one }) {
  // A link that has no player opens its site, which is what its Open says.
  const site = !!one && isLink(one) && !playerOf(one.url ?? "");
  const label = (/** @type {Command} */ c) =>
    c.id === "trash"
      ? C.act.moveToTrash
      : c.id === "folder-with"
        ? M.cmd.folderWith(ids.length)
        : c.id === "open" && site
          ? M.cmd.openLink
          : c.label;
  return entries.flatMap(
    /** @returns {(MenuItem | "-")[]} */ (id) => {
      if (id === "-") return ["-"];
      const command = commandById(id);
      if (!command?.when(s, arg)) return [];
      if (command.part) warm(command.part);
      const key = phone ? "" : keyLabel(command);
      return [
        {
          label: label(command),
          icon: ICONS[id === "open" && site ? "arrow-up-right" : (ICON_OF[id] ?? "file")],
          ...(id === "trash" || id === "delete-now" ? { danger: true } : {}),
          ...(key ? { key } : {}),
          run: () => perform(id, arg, host),
        },
      ];
    },
  );
}

/**
 * Opens a menu in the form the layout takes: at the point on desktop, a sheet on the phone.
 * @param {{label: string, items: (MenuItem | "-")[], at?: {x: number, y: number, up?: boolean}, opener?: HTMLElement,
 *   titled?: boolean, download?: boolean, closed?: () => void}} o
 */
function show({ label, items, at, opener, titled = false, download = false, closed }) {
  if (store.get().layout !== "phone") return openMenu({ label, items, at, opener, look: "fm-menu", closed });
  // On the phone Download leaves the list for the foot bar, beside Done.
  const foot = download ? items.find((it) => it !== "-" && it.label === M.cmd.download) : undefined;
  return openSheetMenu({
    label,
    items: items.filter((it) => it !== foot),
    done: C.act.done,
    titled,
    closed,
    ...(foot && foot !== "-" ? { foot } : {}),
  });
}

/**
 * A row's menu on the items it acts on.
 * @param {string[]} ids @param {{x: number, y: number}} at @param {HTMLElement} [opener] @param {() => void} [closed]
 */
function itemMenu(ids, at, opener, closed) {
  const s = store.get();
  const one = ids.length === 1 ? s.tree?.byId.get(ids[0] ?? "") : undefined;
  if (ids.length === 1 && !one) return;
  const arg = ids.length === 1 ? ids[0] : undefined;
  /** @type {Ctx} */
  const ctx = { s, ids, arg, phone: s.layout === "phone", one };
  show({
    label: one ? one.name : M.nItems(ids.length),
    items: itemsFor(rowEntries(ctx), ctx),
    at,
    opener,
    titled: true,
    download: true,
    closed,
  });
}

/**
 * The menu of a row pointed at (its ⋯, a right-click, a long press): on the selection when the row is in it (on the phone
 * only while ticking). Else on desktop it selects the row, except where that would bring in the pane: the list would narrow
 * under the open menu and its ⋯ move away, so the menu acts on the row alone, ringed (Finder); on the phone it is
 * tinted as selected while the sheet is open, never selected.
 * @param {string} id @param {{x: number, y: number}} at @param {HTMLElement} [opener]
 */
function rowMenu(id, at, opener) {
  const s = store.get();
  const phone = s.layout === "phone";
  if (s.sel.has(id) && (picking(s) || !phone)) return itemMenu([...s.sel], at, opener);
  const ring = !phone && s.paneOn && s.sel.size === 0;
  if (!phone && !ring) {
    select([id]);
    store.flush();
  }
  const row = document.querySelector(`.fm-row[data-id="${CSS.escape(id)}"]`);
  if (ring || phone) row?.classList.add("is-menu");
  itemMenu(ring || phone ? [id] : [...store.get().sel], at, opener, () => row?.classList.remove("is-menu"));
}

/** The place under a button a menu opens at. @param {Element} button */
const below = (button) => {
  const r = button.getBoundingClientRect();
  return { x: r.left, y: r.bottom + BELOW };
};

/** The ⋯ of a row. @param {string} id */
const moreOf = (id) =>
  /** @type {HTMLElement | null} */ (document.querySelector(`.fm-row[data-id="${CSS.escape(id)}"] [data-act="more"]`));

/** Adds a folder, a link or files: the free room's menu, and the phone bar's More under Sort By. @param {{x: number, y: number}} at */
function addMenu(at) {
  const s = store.get();
  /** @type {Ctx} */
  const ctx = { s, ids: [], arg: undefined, phone: s.layout === "phone", one: undefined };
  const upload = (/** @type {string} */ what, /** @type {string} */ label, /** @type {string} */ ic) => ({
    label,
    icon: ICONS[/** @type {keyof typeof ICONS} */ (ic)],
    run: () => perform("upload", what, host),
  });
  show({
    label: M.folder,
    at,
    items: [
      ...itemsFor(["new-folder", "add-link"], ctx),
      // Phone pickers choose files only.
      upload("files", M.uploadFiles, "upload"),
      ...(ctx.phone ? [] : [upload("folder", M.uploadFolder, "folder-up")]),
    ],
  });
}

/** Sort By: the columns a view sorts by, the one in force ticked. @param {{x: number, y: number}} [at] */
function sortMenu(at) {
  const s = store.get();
  const now = s[s.view === "trash" ? "trashSort" : "sort"].key;
  show({
    label: M.sortBy,
    at,
    titled: true,
    items: ["name", "mod", "size", "kind"].map((key) => ({
      label: F.col[/** @type {keyof typeof F.col} */ (key)],
      checked: key === now,
      icon: ICONS.check,
      run: () => perform("sort", key, host),
    })),
  });
}

/**
 * The header's menu. Off a column (Name, the header's free room): every column, ticked where shown, to show or hide. On a
 * column it edits that one (Finder): its own name ticked (unticking hides it), then only the columns not shown, each
 * taking its place; then Move Left and Move Right, the header drag's way for keys and readers. Recents names Modified
 * Last Used, its stand-in there, and every command carries the saved name.
 * @param {{x: number, y: number}} at @param {string} [column]
 */
function columnsMenu(at, column) {
  const s = store.get();
  const shown = movable(s.view, s.cols);
  const i = shown.indexOf(column ?? "");
  const key = savedName(column ?? "");
  const name = (/** @type {string} */ c) =>
    F.col[/** @type {keyof typeof F.col} */ (c === "mod" && s.view === "recents" ? "used" : c)];
  /** @param {string} c @param {boolean} checked @param {string} id @param {string} [arg] @returns {MenuItem} */
  const choice = (c, checked, id, arg = c) => ({
    label: name(c),
    checked,
    toggle: true,
    // The whole list's menu stays open to tick several; one column's is a single pick.
    keep: i < 0,
    glyph: ICONS[COLUMN_GLYPH[c] ?? "file"],
    icon: ICONS.check,
    run: () => perform(id, arg, host),
  });
  if (i < 0) {
    return show({
      label: M.columns,
      at,
      titled: true,
      items: [
        ...COLUMN_CHOICES.map((c) => choice(c, s.cols.includes(c), "col")),
        "-",
        {
          label: F.resetCols,
          glyph: ICONS["rotate-ccw"],
          get disabled() {
            return store.get().cols.join() === initialState().cols.join();
          },
          run: () => perform("col-reset", undefined, host),
        },
      ],
    });
  }
  const swaps = COLUMN_CHOICES.filter((c) => c === key || !s.cols.includes(c)).map((c) =>
    c === key ? choice(c, true, "col") : choice(c, false, "col-swap", `${key}:${c}`),
  );
  /** @type {MenuItem[]} */
  const moves = [
    ...(i > 0
      ? [{ label: M.moveLeft, icon: ICONS["arrow-left"], run: () => perform("col-move", `${column}:-1`, host) }]
      : []),
    ...(i < shown.length - 1
      ? [{ label: M.moveRight, icon: ICONS["arrow-right"], run: () => perform("col-move", `${column}:1`, host) }]
      : []),
  ];
  show({
    label: M.columns,
    at,
    titled: true,
    items: [...swaps, ...(moves.length ? /** @type {const} */ (["-"]) : []), ...moves],
  });
}

/** The phone bar's More: what the bar leaves out. */
function barMenu() {
  const s = store.get();
  /** @type {Ctx} */
  const ctx = { s, ids: [], arg: undefined, phone: true, one: undefined };
  /** @type {(MenuItem | "-")[]} */
  const sort = commandById("sort")?.when(s, undefined)
    ? [{ label: `${M.sortBy}…`, icon: ICONS["arrow-up-down"], run: () => sortMenu() }, "-"]
    : [];
  show({ label: M.folder, items: [...sort, ...itemsFor(["new-folder", "add-link"], ctx)] });
}

/** The path's folded folders, each at its level (All Files is 1). @param {string[]} ids @param {HTMLElement} opener */
function foldMenu(ids, opener) {
  const { x, y } = opener.getBoundingClientRect();
  show({
    label: M.folders,
    at: { x, y, up: true },
    opener,
    items: ids.map((id, i) => ({
      label: store.get().tree?.byId.get(id)?.name ?? "",
      level: i + 2,
      run: () => perform("nav", id, host),
    })),
  });
}

register([
  {
    id: "more",
    label: F.more,
    keys: [],
    when: () => true,
    run(arg) {
      const button = arg ? moreOf(arg) : null;
      if (arg && button) rowMenu(arg, below(button), button);
    },
  },
  {
    // A long press on a row (pointer.js): its menu, where the finger held.
    id: "row-press",
    label: F.more,
    keys: [],
    when: () => true,
    run(arg) {
      if (arg === undefined) return;
      const { id, at } = pressOf(arg);
      rowMenu(id, at);
    },
  },
  {
    id: "sel-more",
    label: C.act.more,
    keys: [],
    when: (s) => s.sel.size > 0,
    run: () => itemMenu([...store.get().sel], { x: 0, y: 0 }),
  },
  { id: "bar-more", label: C.act.more, keys: [], when: () => true, run: barMenu },
  {
    id: "sort-menu",
    label: F.cmd.sort,
    keys: [],
    when: (s) => s.found === null && s.view !== "recents",
    run: () => sortMenu(),
  },
  // The columns' commands act on the saved list: a column shown or hidden, one swapped for another ("column:other") or
  // moved ("column:±1"), each one save.
  {
    id: "col",
    label: M.columns,
    keys: [],
    when: (s) => s.view !== "trash",
    run: (arg) => void (arg && savePrefs({ cols: toggled(store.get().cols, arg) })),
  },
  {
    id: "col-reset",
    label: M.columns,
    keys: [],
    when: (s) => s.view !== "trash",
    run: () => void savePrefs({ cols: initialState().cols }),
  },
  {
    id: "col-swap",
    label: M.columns,
    keys: [],
    when: (s) => s.view !== "trash",
    run(arg) {
      const [at = "", c = ""] = (arg ?? "").split(":");
      void savePrefs({ cols: swapped(store.get().cols, at, c) });
    },
  },
  {
    id: "col-move",
    label: M.columns,
    keys: [],
    when: (s) => s.view !== "trash",
    run(arg) {
      const [c = "", by = "0"] = (arg ?? "").split(":");
      const s = store.get();
      void savePrefs({ cols: placed(s.cols, moved(movable(s.view, s.cols), c, Number(by))) });
    },
  },
  {
    id: "fold",
    label: M.folders,
    keys: [],
    when: () => true,
    run(arg) {
      const button = /** @type {HTMLElement | null} */ (document.querySelector('[data-act="fold"]'));
      if (arg && button) foldMenu(arg.split(","), button);
    },
  },
]);

/** The row under an event's target. @param {EventTarget | null} target */
const rowOf = (target) => (target instanceof Element ? target.closest(".fm-row") : null);

/** The free room around the cards and between them, where Finder's desktop adds. @param {EventTarget | null} t */
const free = (t) =>
  t === document.body || t === document.documentElement || (t instanceof Element && t.matches("#app, #fm-main"));

/** Wires the menus once the page has them: the pointer's way in (a long press on the phone is pointer.js's). @param {Host} page */
export function mountMenus(page) {
  host = page;
  document.addEventListener("contextmenu", (e) => {
    const s = store.get();
    const [row, at] = [rowOf(e.target), { x: e.clientX, y: e.clientY }];
    if (e.target instanceof Element && e.target.closest("input")) return;
    if (row instanceof HTMLElement) {
      e.preventDefault();
      return rowMenu(row.dataset.id ?? "", at);
    }
    // The header: its columns, to show, hide or move; Trash's are fixed. A title itself (its words or sort arrow) opens
    // that column's menu; the room around the titles opens the whole list, so adding or removing a column never needs
    // a title hit first.
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest(".fm-head")) {
      e.preventDefault();
      const title = /** @type {HTMLElement | null} */ (target.closest("[data-c] > *")?.parentElement ?? null);
      if (s.view !== "trash") columnsMenu(at, title?.dataset.c);
      return;
    }
    // Outside the rows, the add menu: not in Trash, over the free room or the list's card but not its header.
    const card = e.target instanceof Element && e.target.closest("#files") && !e.target.closest(".fm-head");
    if (s.view !== "trash" && (free(e.target) || card)) {
      e.preventDefault();
      addMenu(at);
    }
  });
}
