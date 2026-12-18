// The file manager's commands, one table: what menus, bars, tooltips and the keyboard read, so a command is named, keyed
// and enabled in one place. A surface asks `perform(id, arg, host)`; it never holds the command's work.
/** @import {State} from "./state.js" */
/** @import {Item} from "./tree.js" */
import { F } from "../core/copy-library.js";
import { range } from "./range.js";
import { picking, searching, sideFloating, sideShown, store } from "./state.js";
import { closure, orderOf, ticked } from "./tree.js";

/**
 * @typedef {{key: string, mod?: boolean, shift?: boolean, alt?: boolean, only?: "mac" | "other"}} Chord
 *   `key`: KeyboardEvent.key; `mod`: Command on a Mac, Control elsewhere; `shift`, `alt`: held, else not held; `only`: the platform that has it
 * @typedef {{load: () => void, ready: Promise<unknown>}} Host what a command may ask of the page: to read the library
 *   again, and the moment the regions that registered their commands after first paint are in
 * @typedef {{id: string, label: string, keys: readonly Chord[], when: (state: State, arg: string | undefined) => boolean,
 *   run: (arg: string | undefined, host: Host) => void, part?: keyof import("./regions.js").Regions}} Command
 *   `part`: the lazy region its work lives in, warmed when a trigger or an enabled menu entry shows intent; `when`: whether it applies to the state in front and the row it points at; a menu or bar greys by it, and a key and a
 *   tap both respect it
 */

/** The ids a command acts on: the one it was pointed at, else the selection. @param {string | undefined} arg */
const targets = (arg) => (arg ? [arg] : [...store.get().sel]);

/** @param {string[]} ids @param {string | null} [anchor] @param {boolean} [multi] */
export function select(ids, anchor = ids.at(-1) ?? null, multi = ids.length > 1) {
  store.set({ sel: new Set(ids), multi, anchor: anchor ?? store.get().anchor, focus: ids.at(-1) ?? store.get().focus });
}

/** Adds or takes away one row, leaving the rest: a tick, or a Cmd or Ctrl click. @param {string} id @param {ReadonlySet<string>} [base] */
function toggle(id, base = store.get().sel) {
  const sel = new Set(base);
  if (!sel.delete(id)) sel.add(id);
  store.set({ sel, multi: true, anchor: id, focus: id });
}

/** Selects every row from the anchor to `id`; the anchor stays, so the next one reaches from the same place. @param {string} id */
export function extendTo(id) {
  const s = store.get();
  store.set({ sel: new Set(range(orderOf(s), s.anchor, id)), multi: true, focus: id });
}

/** A chooser's tick on one row, by its folder rule (tree.js `ticked`): the other ticks stay. @param {string} id */
function tick(id) {
  const { tree, sel } = store.get();
  if (tree) store.set({ sel: ticked(tree, sel, id), multi: true, anchor: id, focus: id });
}

/** A chooser's Shift click: every row from the anchor to `id` ticked (a folder with all inside it), added to the ticks. @param {string} id */
function tickTo(id) {
  const s = store.get();
  if (!s.tree || s.anchor === null) return tick(id);
  const tree = s.tree;
  const sel = new Set([...s.sel, ...range(orderOf(s), s.anchor, id).flatMap((r) => closure(tree, r))]);
  store.set({ sel, multi: true, focus: id });
}

/**
 * Shows another view. Select mode carries its ticks from folder to folder, never into another view, and a chooser's ticks
 * are always kept; a search, the pulled field and the floating sidebar end with the move.
 * @param {{view: State["view"], folder: string | null, group: string | null}} to
 */
function arrive(to) {
  const s = store.get();
  const carry = s.chooser || (s.selmode && s.view === "files" && to.view === "files");
  store.set({
    ...to,
    ...(carry ? {} : { sel: new Set(), anchor: null, multi: false }),
    focus: null,
    sideOpen: false,
    q: "",
    found: null,
    pull: false,
  });
}

/** The address of a folder, every other query (the gallery's state) kept. @param {string | null} folder */
function addressOf(folder) {
  const url = new URL(location.href);
  if (folder) url.searchParams.set("f", folder);
  else url.searchParams.delete("f");
  return `${url.pathname}${url.search}`;
}

/**
 * Moves to a view and records it, so Back returns to the one before. A chooser records nothing: its page owns the
 * address and what Back does.
 * @param {State["view"]} view @param {string | null} folder @param {string | null} [group]
 */
export function go(view, folder, group = null) {
  const to = { view, folder, group };
  if (!store.get().chooser) history.pushState(to, "", addressOf(folder));
  arrive(to);
  scrollTo({ top: 0 });
}

/** The sort the view in front reads and its state key. @param {State} s */
const sortOf = (s) => (s.view === "trash" ? "trashSort" : "sort");

/** @type {Map<string, Command>} */
const table = new Map();

/** Adds commands to the table: a lazy region registers its own when it loads, before it is asked for them. @param {readonly Command[]} commands */
export function register(commands) {
  for (const c of commands) table.set(c.id, c);
}

/**
 * A command a tap on a row asks for, with no name, key or condition: it acts on the row it points at, when the library has it.
 * @param {string} id @param {(item: Item, s: State, host: Host) => void} run @returns {Command}
 */
const tap = (id, run) => ({
  id,
  label: "",
  keys: [],
  when: () => true,
  run(arg, host) {
    const item = arg === undefined ? undefined : store.get().tree?.byId.get(arg);
    if (item) run(item, store.get(), host);
  },
});

register([
  {
    id: "open",
    label: F.cmd.open,
    keys: [
      { key: "Enter", only: "other" },
      { key: "o", mod: true },
      { key: "ArrowDown", mod: true, only: "mac" },
    ],
    when: (s, arg) => arg !== undefined || s.sel.size > 0,
    run(arg, host) {
      const [id] = targets(arg);
      const item = id === undefined ? undefined : store.get().tree?.byId.get(id);
      if (!item || store.get().view === "trash") return;
      // A file opens in the large view, or shows its details where bloop has nothing to show of it (large.js).
      // A chooser's folder opens in place.
      if (item.isFolder && store.get().chooser) perform("toggle-open", item.id, host);
      else if (item.isFolder) go("files", item.id);
      else perform("large", item.id, host);
    },
  },
  // A tap on a row, and what its modifiers make of it: a click, Cmd or Ctrl click, Shift click, and a tick on its picture.
  // A chooser never replaces its ticks: on the phone a tap ticks (a folder opens in place), wider a click only previews.
  tap("row", (item, s, host) => {
    if (s.chooser && s.layout !== "phone") return store.set({ peek: item.id, anchor: item.id, focus: item.id });
    if (s.chooser) return item.isFolder ? perform("toggle-open", item.id, host) : tick(item.id);
    // On the phone a tap opens (a folder, in select mode, to carry the ticks into it).
    if (s.layout === "phone" && s.selmode && item.isFolder && s.view !== "trash") return go("files", item.id);
    if (picking(s)) return toggle(item.id);
    if (s.layout === "phone") return perform("open", item.id, host);
    select([item.id]);
  }),
  tap("toggle", (item, s) => (s.chooser ? tick(item.id) : toggle(item.id))),
  // From the anchor to the row; with no anchor, or on the phone (no Shift), a plain click.
  tap("range", (item, s, host) => {
    if (s.chooser && s.layout !== "phone") return tickTo(item.id);
    return s.anchor !== null && s.layout !== "phone" ? extendTo(item.id) : perform("row", item.id, host);
  }),
  // A folder's picture opens it in place; any other ticks the row, which starts a pick (on the phone, select mode). A
  // chooser's picture always ticks.
  tap("pic", (item, s, host) => {
    if (s.chooser) return tick(item.id);
    if (item.isFolder && !picking(s)) return perform("toggle-open", item.id, host);
    if (s.layout === "phone") store.set({ selmode: true });
    toggle(item.id, picking(store.get()) ? s.sel : new Set());
  }),
  {
    id: "toggle-open",
    label: F.cmd.toggleOpen,
    keys: [],
    when: (s) => s.view !== "trash",
    run(arg) {
      const s = store.get();
      if (!arg || s.view === "trash") return;
      const next = new Set(s.open);
      // A found folder is a row of the results, never open in place: it opens as itself. A chooser never moves into a
      // folder: the search ends with the folder open in place, and every folder above it.
      if (searching(s) && !s.chooser) return go("files", arg);
      if (searching(s)) {
        for (let id = /** @type {string | null} */ (arg); id; id = s.tree?.byId.get(id)?.parent ?? null) next.add(id);
        return store.set({ open: next, q: "", found: null, pull: false });
      }
      if (!next.delete(arg)) next.add(arg);
      store.set({ open: next });
    },
  },
  {
    id: "side",
    label: F.cmd.side,
    keys: [
      { key: "s", mod: true, alt: true, only: "mac" },
      { key: "b", mod: true, only: "other" },
    ],
    when: () => true,
    run() {
      const s = store.get();
      store.set(s.layout === "wide" ? { sideHidden: sideShown(s) } : { sideOpen: !s.sideOpen });
    },
  },
  {
    id: "side-close",
    label: F.hideSidebar,
    keys: [{ key: "Escape" }],
    when: sideFloating,
    run: () => store.set({ sideOpen: false }),
  },
  {
    id: "pane",
    label: F.cmd.pane,
    keys: [{ key: "p", alt: true }],
    when: () => true,
    run: () => store.set({ paneOn: !store.get().paneOn }),
  },
  {
    // A place in the sidebar or the path: "root", "recents", "trash", "kind:<type>" or a folder's id. A Trash that was
    // emptied is not a place: every way in lands on All Files.
    id: "nav",
    label: F.cmd.open,
    keys: [],
    when: () => true,
    run(arg) {
      const [place = "root", type] = (arg ?? "root").split(":");
      const { tree } = store.get();
      if (place === "kind") go("kind", null, type ?? null);
      else if (place === "recents") go("recents", null);
      else if (place === "trash") tree?.trash.length ? go("trash", null) : go("files", null);
      else go("files", place === "root" ? null : place);
    },
  },
  {
    id: "sort",
    label: F.cmd.sort,
    keys: [],
    when: (s) => s.view !== "recents" && !searching(s),
    run(arg) {
      const s = store.get();
      const [name, was] = [sortOf(s), s[sortOf(s)]];
      if (arg) store.set({ [name]: was.key === arg ? { key: arg, dir: -was.dir } : { key: arg, dir: 1 } });
    },
  },
  { id: "reload", label: F.cmd.reload, keys: [], when: (s) => s.error !== null, run: (_arg, host) => host.load() },
]);

/** Alt rewrites a letter on a Mac (Alt+P types "π"), so an Alt chord names the physical key. @param {KeyboardEvent} e @param {Chord} chord */
const keyed = (e, chord) =>
  chord.alt && /^[a-z]$/i.test(chord.key)
    ? e.code === `Key${chord.key.toUpperCase()}`
    : e.key.toLowerCase() === chord.key.toLowerCase();

/** @param {KeyboardEvent} e @param {boolean} mac @param {Chord} chord */
const pressed = (e, mac, chord) =>
  keyed(e, chord) &&
  (mac ? e.metaKey : e.ctrlKey) === !!chord.mod &&
  !(mac ? e.ctrlKey : e.metaKey) &&
  e.altKey === !!chord.alt &&
  e.shiftKey === !!chord.shift &&
  (chord.only === undefined || chord.only === (mac ? "mac" : "other"));

/** The command a key press is, when it applies to the state in front. @param {KeyboardEvent} e @param {State} s @param {boolean} mac */
export const commandFor = (e, s, mac) =>
  [...table.values()].find((c) => c.when(s, undefined) && c.keys.some((chord) => pressed(e, mac, chord)));

/** A command by id, for the surfaces that name it (a bar's button, a menu's row). @param {string} id */
export const commandById = (id) => table.get(id);

/** Runs a command by id when it applies; an id no region has registered, or one that does not apply, does nothing. @param {string} id @param {string | undefined} arg @param {Host} host */
export function perform(id, arg, host) {
  const command = table.get(id);
  if (command?.when(store.get(), arg)) command.run(arg, host);
}

/**
 * The argument of `row-press`, a long press on a row (pointer.js runs it, the page's region registers what it does): where
 * it was held, then the row's id, last since an id may hold any character.
 * @param {string} id @param {{x: number, y: number}} at
 */
export const pressArg = (id, at) => `${at.x},${at.y},${id}`;

/** The row and the point a `row-press` argument names. @param {string} arg */
export function pressOf(arg) {
  const [x = "", y = ""] = arg.split(",", 2);
  return { id: arg.slice(x.length + y.length + 2), at: { x: Number(x), y: Number(y) } };
}

/** Back and Forward: the view the entry recorded, else the top of All Files. @param {unknown} recorded */
export function restore(recorded) {
  const to = /** @type {{view?: State["view"], folder?: string | null, group?: string | null} | null} */ (recorded);
  arrive({ view: to?.view ?? "files", folder: to?.folder ?? null, group: to?.group ?? null });
}
