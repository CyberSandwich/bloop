// The file manager's menus: a row's (its ⋯, a right-click, a long press on the phone), the free room's (the add menu), the
// phone bar's More, Sort By, the header's columns and the path's folded folders. Each item is a command from the table: its name and key are
// the command's, it is shown when the command applies to what the menu is about (`when`), and it runs through `perform`.
// The menu itself is core/menu.js (a popover at the pointer) or its phone form, a sheet (core/menu-sheet.js).
/** @import {State} from "./state.js" */
/** @import {Command} from "./commands.js" */
/** @import {Item} from "./tree.js" */
/** @import {MenuItem} from "../core/menu.js" */
import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { openFileMenu } from "../core/menu-sheet.js";
import { playerOf } from "../shared/links.js";
import { keyLabel } from "./chords.js";
import { chosen } from "./chosen.js";
import { CHROME_ICONS } from "./chrome-icons.js";
import { COLUMN_CHOICES, movable, moved, placed, savedName, swapped, toggled } from "./col-order.js";
import { commandById, perform, register } from "./commands.js";
import { rowOf } from "./drawn.js";
import { pressOf } from "./gesture.js";
import { GLYPHS } from "./glyph.js";
import { rowEntries } from "./menu-entries.js";
import { MENU_ICONS } from "./menu-icons.js";
import { select } from "./picks.js";
import { savePrefs } from "./prefs.js";
import { warm } from "./regions.js";
import { choosing, initialState, picking, store } from "./state.js";
import { isLink } from "./tree.js";
import "./pending.js";

const ICONS = { ...GLYPHS, ...CHROME_ICONS, ...MENU_ICONS };

/** New Module's kinds (new-module.js, with the modules' index): module code, so only once modules are open to this member. @type {typeof import("./new-module.js") | null} */
let maker = null;
/** @type {Promise<typeof import("./new-module.js") | null> | null} */
let making = null;
const loadMaker = () =>
  (making ??= import("./new-module.js").then(
    (m) => {
      maker = m;
      return m;
    },
    () => {
      making = null;
      return null;
    },
  ));
/** Whether New has a module to offer. Asked as the add rows are drawn, so the kinds are in before one is pressed. */
function canMake() {
  const on = store.get().answer?.switches.modules === "on";
  if (on) void loadMaker();
  return on;
}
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
  present: "presentation",
  "open-tab": "arrow-up-right",
  retry: "rotate-ccw",
  support: "mail",
  reveal: "folder-search",
  rename: "pencil",
  info: "info",
  "to-page": "globe",
  preselect: "square-check",
  unpreselect: "square-minus",
  pin: "pin",
  unpin: "pin",
  copy: "copy",
  move: "folder-input",
  "folder-with": "folder-plus",
  download: "download",
  save: "folder-input",
  trash: "trash-2",
  unlist: "trash-2",
  restore: "rotate-ccw",
  "delete-now": "trash-2",
  select: "square-check",
  "select-all": "square-check",
  "clear-selection": "x",
  "sort-menu": "arrow-up-down",
  "new-folder": "folder-plus",
  "add-link": "link",
  upload: "upload",
});

/** The gap under a button its menu opens at. */
const BELOW = 4;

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
      if (id === "new-module") return maker ? [maker.newModuleItem(ICONS.shapes, arg)] : [];
      const key = phone ? "" : keyLabel(command);
      return [
        {
          label: label(command),
          icon: ICONS[id === "open" && site ? "arrow-up-right" : (ICON_OF[id] ?? "file")],
          ...(["trash", "unlist", "delete-now"].includes(id) ? { danger: true } : {}),
          ...(key ? { key } : {}),
          run: () => perform(id, arg),
        },
      ];
    },
  );
}

/**
 * Opens a menu in the form the layout takes: at the point on desktop, a sheet on the phone.
 * @param {{label: string, items: (MenuItem | "-")[], at?: {x: number, y: number, up?: boolean}, opener?: HTMLElement,
 *   titled?: boolean, closed?: () => void}} o
 */
function show({ label, items, at, opener, titled = false, closed }) {
  return openFileMenu(store.get().layout === "phone", { label, items, done: C.act.done, at, opener, titled, closed });
}

/**
 * A row's menu on the items it acts on.
 * @param {string[]} ids @param {{x: number, y: number}} at @param {HTMLElement} [opener] @param {() => void} [closed]
 */
function itemMenu(ids, at, opener, closed) {
  const s = store.get();
  const one = ids.length === 1 ? s.tree?.byId.get(ids[0] ?? "") : undefined;
  if (ids.length === 1 && !one) return closed?.();
  const arg = ids.length === 1 ? ids[0] : undefined;
  /** @type {Ctx} */
  const ctx = { s, ids, arg, phone: s.layout === "phone", one };
  const more = arg ? (s.acts?.(arg) ?? []) : [];
  const items = [...itemsFor(rowEntries(ctx), ctx), ...(more.length ? [/** @type {const} */ ("-"), ...more] : [])];
  if (!items.length) return closed?.();
  show({
    label: one ? one.name : M.nItems(ids.length),
    items,
    at,
    opener,
    titled: true,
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
  const held = chosen(s);
  if (held.includes(id) && (picking(s) || !phone)) return itemMenu(held, at, opener);
  // A chooser's ticks are what it presents: a menu leaves them as they are. In a session's list a press shows, never selects.
  const ring = !phone && (choosing(s) || !!s.show || (s.paneOn && s.sel.size === 0));
  if (!phone && !ring) {
    select([id]);
    store.flush();
  }
  const row = rowOf(id);
  if (ring || phone) row?.classList.add("is-menu");
  itemMenu(ring || phone ? [id] : chosen(store.get()), at, opener, () => row?.classList.remove("is-menu"));
}

/** The place under a button a menu opens at. @param {Element} button */
const below = (button) => {
  const r = button.getBoundingClientRect();
  return { x: r.left, y: r.bottom + BELOW };
};

/** The ⋯ of a row. @param {string} id */
const moreOf = (id) => /** @type {HTMLElement | null} */ (rowOf(id)?.querySelector('[data-act="more"]') ?? null);

/** What can be added besides an upload, the most likely first (the sidebar's order, side.js ADD_ROWS). */
const ADDS = ["new-folder", "add-link", "new-module"];

/**
 * Adds files, a folder, a link or a module, in the sidebar's order: the free room's menu, and an empty folder's Add.
 * @param {{at: {x: number, y: number}} | {opener: HTMLElement}} where @param {string} [to] the folder they go into
 *   ("root": the top), else the one in view
 */
export function addMenu(where, to) {
  const s = store.get();
  /** @type {Ctx} */
  const ctx = { s, ids: [], arg: to, phone: s.layout === "phone", one: undefined };
  const upload = (/** @type {string} */ what, /** @type {string} */ label, /** @type {string} */ ic) => ({
    label,
    icon: ICONS[/** @type {keyof typeof ICONS} */ (ic)],
    run: () => perform("upload", to ? `${what}:${to}` : what),
  });
  const items = [
    ...(commandById("upload")?.when(s, to) ? [upload("files", M.uploadFiles, "upload")] : []),
    // Phone pickers choose files only, and a folder needs a library to go into.
    ...(ctx.phone || s.bare ? [] : [upload("folder", M.uploadFolder, "folder-up")]),
    ...itemsFor(ADDS, ctx),
  ];
  if (items.length) show({ label: F.add, ...where, items });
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
      run: () => perform("sort", key),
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
    run: () => perform(id, arg),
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
          run: () => perform("col-reset", undefined),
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
      ? [{ label: M.moveLeft, icon: ICONS["arrow-left"], run: () => perform("col-move", `${column}:-1`) }]
      : []),
    ...(i < shown.length - 1
      ? [{ label: M.moveRight, icon: ICONS["arrow-right"], run: () => perform("col-move", `${column}:1`) }]
      : []),
  ];
  show({
    label: M.columns,
    at,
    titled: true,
    items: [...swaps, ...(moves.length ? /** @type {const} */ (["-"]) : []), ...moves],
  });
}

/** The phone bar's More: what the bar leaves out. Where files are chosen, what is done with the ticked ones is among it. */
function barMenu() {
  const s = store.get();
  const ids = choosing(s) && s.selmode ? chosen(s) : [];
  const one = ids.length === 1 ? s.tree?.byId.get(ids[0] ?? "") : undefined;
  const picks = choosing(s) && s.selmode ? ["select-all", "clear-selection"] : [];
  /** @type {Ctx} */
  const ctx = { s, ids: [], arg: undefined, phone: true, one: undefined };
  /** @type {(MenuItem | "-")[]} */
  const sort = commandById("sort")?.when(s, undefined)
    ? [{ label: `${M.sortBy}…`, icon: ICONS["arrow-up-down"], run: () => sortMenu() }, "-"]
    : [];
  const items = [...sort, ...itemsFor(choosing(s) ? picks : ADDS, ctx)];
  if (!ids.length) return show({ label: M.folder, items });
  /** @type {Ctx} */
  const held = { s, ids, arg: one?.id, phone: true, one };
  show({
    label: one ? one.name : M.nItems(ids.length),
    titled: true,
    items: [...items, "-", ...itemsFor(rowEntries(held), held)],
  });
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
      run: () => perform("nav", id),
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
    when: (s) => chosen(s).length > 0,
    run: () => itemMenu(chosen(store.get()), { x: 0, y: 0 }),
  },
  {
    id: "new-module",
    label: M.newModule,
    keys: [],
    when: (s) => s.view !== "trash" && canMake(),
    // From the sidebar's row or the dock's button, beside it; in a menu it is an item that leads on (`itemsFor`).
    async run() {
      const kinds = maker ?? (await loadMaker());
      const button = /** @type {HTMLElement | null} */ (document.querySelector('[data-act="new-module"]'));
      if (kinds)
        show({
          label: M.newModule,
          titled: true,
          items: kinds.newModuleItems(),
          ...(button ? { opener: button } : {}),
        });
    },
  },
  {
    // An empty folder's Add (list.js): what it adds goes into that folder.
    id: "add-to",
    label: F.add,
    keys: [],
    when: (_s, arg) => arg !== undefined,
    run(arg) {
      const button = document.querySelector(`[data-act="add-to"][data-id="${CSS.escape(arg ?? "")}"]`);
      if (button instanceof HTMLElement) addMenu({ opener: button }, arg);
    },
  },
  { id: "bar-more", label: C.act.more, keys: [], when: () => true, run: barMenu },
  {
    id: "sort-menu",
    label: M.sortBy,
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
const rowAt = (target) => (target instanceof Element ? target.closest(".fm-row") : null);

/** The free room around the cards and between them, where Finder's desktop adds. @param {EventTarget | null} t */
const free = (t) =>
  t === document.body || t === document.documentElement || (t instanceof Element && t.matches("#app, #fm-main"));

/** Wires the menus once the page has them: the pointer's way in (a long press on the phone is pointer.js's). */
export function mountMenus() {
  document.addEventListener("contextmenu", (e) => {
    const s = store.get();
    if (s.away) return;
    const [row, at] = [rowAt(e.target), { x: e.clientX, y: e.clientY }];
    if (e.target instanceof Element && e.target.closest("input")) return;
    if (row instanceof HTMLElement) {
      // Shift asks for the browser's own menu, which copies a visitor's row's address.
      if (e.shiftKey && row.matches("a")) return;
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
    // A guest adds nothing, nor does a session's list here: the browser's own menu.
    if (s.guest || s.show) return;
    // Outside the rows, the add menu: not in Trash, over the free room or the list's card but not its header.
    const card = e.target instanceof Element && e.target.closest("#files") && !e.target.closest(".fm-head");
    if (s.view !== "trash" && (free(e.target) || card)) {
      e.preventDefault();
      addMenu({ at });
    }
  });
}
