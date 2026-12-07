// The file manager's commands, one table: what menus, bars, tooltips and the keyboard read, so a command is named, keyed
// and enabled in one place. A surface asks `perform(id, arg, host)`; it never holds the command's work.
/** @import {State} from "./files-state.js" */
import { F } from "../core/copy-files.js";
import { picking, sideFloating, sideShown, store } from "./files-state.js";
import { orderOf } from "./tree.js";

/**
 * @typedef {{key: string, mod?: boolean, shift?: boolean, alt?: boolean, only?: "mac" | "other"}} Chord
 *   `key`: KeyboardEvent.key; `mod`: Command on a Mac, Control elsewhere; `shift`, `alt`: held, else not held; `only`: the platform that has it
 * @typedef {{load: () => void, ready: Promise<unknown>}} Host what a command may ask of the page: to read the library
 *   again, and the moment the regions that registered their commands after first paint are in
 * @typedef {{id: string, label: string, keys: readonly Chord[], when: (state: State, arg: string | undefined) => boolean,
 *   run: (arg: string | undefined, host: Host) => void}} Command
 *   `when`: whether it applies to the state in front and the row it points at; a menu or bar greys by it, and a key and a
 *   tap both respect it
 */

/** The ids a command acts on: the one it was pointed at, else the selection. @param {string | undefined} arg */
const targets = (arg) => (arg ? [arg] : [...store.get().sel]);

/** @param {string[]} ids @param {string | null} [anchor] @param {boolean} [multi] */
export function select(ids, anchor = ids.at(-1) ?? null, multi = ids.length > 1) {
  store.set({ sel: new Set(ids), multi, anchor: anchor ?? store.get().anchor, focus: ids.at(-1) ?? store.get().focus });
}

/** The address of a folder, every other query (the gallery's state) kept. @param {string | null} folder */
function addressOf(folder) {
  const url = new URL(location.href);
  if (folder) url.searchParams.set("f", folder);
  else url.searchParams.delete("f");
  return `${url.pathname}${url.search}`;
}

/**
 * Moves to a view and records it, so Back returns to the one before.
 * @param {State["view"]} view @param {string | null} folder @param {string | null} [group]
 */
export function go(view, folder, group = null) {
  const to = { view, folder, group };
  history.pushState(to, "", addressOf(folder));
  store.set({ ...to, sel: new Set(), anchor: null, focus: null, multi: false, sideOpen: false });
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

register([
  {
    id: "open",
    label: F.cmd.open,
    keys: [
      { key: "o", mod: true },
      { key: "ArrowDown", mod: true, only: "mac" },
      { key: "Enter", only: "other" },
    ],
    when: (s, arg) => arg !== undefined || s.sel.size > 0,
    run(arg) {
      const [id] = targets(arg);
      const item = id === undefined ? undefined : store.get().tree?.byId.get(id);
      if (!item || store.get().view === "trash") return;
      if (item.isFolder) go("files", item.id);
      else select([item.id]);
    },
  },
  { id: "select", label: F.cmd.select, keys: [], when: () => true, run: (arg) => arg && select([arg]) },
  {
    // The picture of a row: a folder opens in place; a file is picked like a click on it (ticks come with multi-select).
    id: "pic",
    label: F.cmd.select,
    keys: [],
    when: () => true,
    run(arg, host) {
      const folder = arg !== undefined && store.get().tree?.byId.get(arg)?.isFolder;
      perform(folder && !picking(store.get()) ? "toggle-open" : "select", arg, host);
    },
  },
  {
    id: "select-all",
    label: F.cmd.selectAll,
    keys: [{ key: "a", mod: true }],
    when: (s) => orderOf(s).some((id) => !s.sel.has(id)),
    run: () => select(orderOf(store.get()), undefined, true),
  },
  {
    id: "clear-selection",
    label: F.cmd.clearSelection,
    keys: [{ key: "Escape" }],
    when: (s) => s.sel.size > 0 && !sideFloating(s),
    run: () => select([]),
  },
  {
    id: "toggle-open",
    label: F.cmd.toggleOpen,
    keys: [],
    when: (s) => s.view !== "trash",
    run(arg) {
      const { open, view } = store.get();
      if (!arg || view === "trash") return;
      const next = new Set(open);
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
    when: (s) => s.view !== "recents",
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

/** Every registered command, in registration order, for the shortcuts list. */
export const commandList = () => [...table.values()];

/** A command by id, for the surfaces that name it (a bar's button, a menu's row). @param {string} id */
export const commandById = (id) => table.get(id);

/** Runs a command by id when it applies; an id no region has registered, or one that does not apply, does nothing. @param {string} id @param {string | undefined} arg @param {Host} host */
export function perform(id, arg, host) {
  const command = table.get(id);
  if (command?.when(store.get(), arg)) command.run(arg, host);
}

/** Back and Forward: the view the entry recorded, else the top of All Files. @param {unknown} recorded */
export function restore(recorded) {
  const to = /** @type {{view?: State["view"], folder?: string | null, group?: string | null} | null} */ (recorded);
  store.set({
    view: to?.view ?? "files",
    folder: to?.folder ?? null,
    group: to?.group ?? null,
    sel: new Set(),
    anchor: null,
    focus: null,
    multi: false,
  });
}
