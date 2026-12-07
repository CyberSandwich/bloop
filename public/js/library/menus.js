// The file manager's menus: a row's (its ⋯, a right-click, a long press on the phone), the free room's (the add menu), the
// phone bar's More, Sort By and the path's folded folders. Each item is a command from the table: its name and key are
// the command's, it is shown when the command applies to what the menu is about (`when`), and it runs through `perform`.
// The menu itself is core/menu.js (a popover at the pointer) or its phone form, a sheet (core/menu-sheet.js).
/** @import {State} from "./files-state.js" */
/** @import {Command, Host} from "./commands.js" */
/** @import {Item} from "./tree.js" */
/** @import {MenuItem} from "../core/menu.js" */
import { F } from "../core/copy-files.js";
import { C } from "../core/copy-files-chrome.js";
import { M } from "../core/copy-files-menus.js";
import { openMenu } from "../core/menu.js";
import { openSheetMenu } from "../core/menu-sheet.js";
import { keyLabel } from "./chords.js";
import { CHROME_ICONS } from "./chrome-icons.js";
import { commandById, perform, register, select } from "./commands.js";
import { picking, store } from "./files-state.js";
import { GLYPHS } from "./glyph.js";
import { rowEntries } from "./menu-entries.js";
import { MENU_ICONS } from "./menu-icons.js";
import { warm } from "./regions.js";
import "./pending.js";

const ICONS = { ...GLYPHS, ...CHROME_ICONS, ...MENU_ICONS };
/** What each command's item draws. */
const ICON_OF = /** @type {Record<string, keyof typeof ICONS>} */ ({
  open: "maximize",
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

/** A press held this long, moving less than the slop, is a long press. */
const LONG_PRESS_MS = 500;
const PRESS_SLOP = 8;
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
function itemsFor(entries, { s, ids, arg, phone }) {
  const label = (/** @type {Command} */ c) =>
    c.id === "trash" ? C.act.moveToTrash : c.id === "folder-with" ? M.cmd.folderWith(ids.length) : c.label;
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
          icon: ICONS[ICON_OF[id] ?? "file"],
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
    items: ["name", "mod", "size", "kind"].map((key) => ({
      label: F.col[/** @type {keyof typeof F.col} */ (key)],
      checked: key === now,
      icon: ICONS.check,
      run: () => perform("sort", key, host),
    })),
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

/** One press, one menu: a press held on a row opens its sheet, and the click that follows its release is not a click. */
function longPress() {
  let swallow = false;
  addEventListener(
    "click",
    (e) => {
      if (!swallow) return;
      swallow = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
  addEventListener("pointerdown", (e) => {
    const row = rowOf(e.target);
    if (
      !(row instanceof HTMLElement) ||
      store.get().layout !== "phone" ||
      e.button ||
      (e.target instanceof Element && e.target.closest("button"))
    )
      return;
    const [x, y, stop] = [e.clientX, e.clientY, new AbortController()];
    let fired = false;
    const end = () => {
      clearTimeout(timer);
      stop.abort();
    };
    const timer = setTimeout(() => {
      fired = swallow = true;
      rowMenu(row.dataset.id ?? "", { x, y });
    }, LONG_PRESS_MS);
    const on = { capture: true, signal: stop.signal };
    addEventListener("pointerup", end, on);
    addEventListener("pointercancel", end, on);
    addEventListener(
      "pointermove",
      (m) => !fired && Math.hypot(m.clientX - x, m.clientY - y) > PRESS_SLOP && end(),
      on,
    );
    // A context menu event in the same press (Android's long press) is the menu already: swallowed once it fired.
    addEventListener(
      "contextmenu",
      (c) => {
        if (fired) {
          c.preventDefault();
          c.stopImmediatePropagation();
        }
        end();
      },
      on,
    );
  });
}

/** Wires the menus once the page has them: the pointer's and the press's ways in. @param {Host} page */
export function mountMenus(page) {
  host = page;
  longPress();
  document.addEventListener("contextmenu", (e) => {
    const s = store.get();
    const [row, at] = [rowOf(e.target), { x: e.clientX, y: e.clientY }];
    if (e.target instanceof Element && e.target.closest("input")) return;
    if (row instanceof HTMLElement) {
      e.preventDefault();
      return rowMenu(row.dataset.id ?? "", at);
    }
    // Outside the rows, the add menu: not in Trash, over the free room or the list's card but not its header.
    const card = e.target instanceof Element && e.target.closest("#files") && !e.target.closest(".fm-head");
    if (s.view !== "trash" && (free(e.target) || card)) {
      e.preventDefault();
      addMenu(at);
    }
  });
}
