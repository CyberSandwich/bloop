// The file manager's commands, one table: what menus, bars, tooltips and the keyboard read, so a command is named, keyed
// and enabled in one place. A surface asks `perform(id, arg, host)`; it never holds the command's work.
/** @import {State} from "./state.js" */
/** @import {Item} from "./tree.js" */
import { F } from "../core/copy-library.js";
import { chosen } from "./chosen.js";
import { extendTo, flip, keyedRow, movedTo, select, toggle } from "./picks.js";
import { pathOf } from "./places.js";
import { choosing, picking, searching, sideFloating, sideShown, store } from "./state.js";
import { onPage, PAGE, placeOf, tickable } from "./tree.js";

/**
 * @typedef {{key: string, mod?: boolean, shift?: boolean, alt?: boolean, only?: "mac" | "other"}} Chord
 *   `key`: KeyboardEvent.key; `mod`: Command on a Mac, Control elsewhere; `shift`, `alt`: held, else not held; `only`: the platform that has it
 * @typedef {{load: () => unknown, ready: Promise<unknown>, writing?: Set<Promise<unknown>>}} Host what a command may ask of the page: to read the library
 *   again (awaited where what follows needs it), and the moment the regions that registered their commands after first paint are in;
 *   `writing`: the writes no answer has come to yet (writes.js)
 * @typedef {{id: string, label: string, keys: readonly Chord[], when: (state: State, arg: string | undefined) => boolean,
 *   run: (arg: string | undefined, host: Host) => void, part?: keyof import("./regions.js").Regions}} Command
 *   `part`: the lazy region its work lives in, warmed when a trigger or an enabled menu entry shows intent; `when`: whether it applies to the state in front and the row it points at; a menu or bar greys by it, and a key and a
 *   tap both respect it
 */

/** The page's host, for the regions that load later; set once, as the page puts up its list (viewing.js). @type {{host: Host}} */
export const page = { host: { load() {}, ready: Promise.resolve() } };

/** The ids a command acts on: the one it was pointed at, else the selection. @param {string | undefined} arg */
const targets = (arg) => (arg ? [arg] : chosen(store.get()));

/**
 * Shows another view, with what stays picked there (picks.js); a search, the pulled field and the floating sidebar end with
 * the move.
 * @param {Place} to
 */
function arrive(to) {
  const s = store.get();
  store.set({
    ...to,
    ...movedTo(s, to),
    focus: null,
    sideOpen: false,
    q: "",
    found: null,
    pull: false,
  });
}

/** The address of a place, every other query (the gallery's state) kept. @param {Place} at */
function addressOf({ folder, space }) {
  const url = new URL(location.href);
  if (space) url.searchParams.set("space", space);
  else url.searchParams.delete("space");
  if (folder) url.searchParams.set("f", folder);
  else url.searchParams.delete("f");
  return `${url.pathname}${url.search}`;
}

/**
 * Moves to a view and records it, so Back returns to the one before. A chooser records nothing: its page owns the
 * address and what Back does.
 * @param {State["view"]} view @param {string | null} place a folder's id, or a top (tree.js `placeOf`) @param {string | null} [group]
 */
export function go(view, place, group = null) {
  /** @type {Place} */
  const to = {
    view,
    folder: place === PAGE ? null : place,
    space: onPage(store.get().tree, place) ? PAGE : null,
    group,
  };
  const move = () => {
    if (!store.get().chooser) history.pushState(to, "", addressOf(to));
    arrive(to);
    scrollTo({ top: 0 });
  };
  if (!leaving?.(to, move)) move();
}

/** @typedef {{view: State["view"], folder: string | null, space: "page" | null, group: string | null}} Place */
/** What may hold a move to another view (page-confirm.js): true, and it calls `move` itself once the user says so. @type {((to: Place, move: () => void) => boolean) | null} */
let leaving = null;
/** @param {NonNullable<typeof leaving>} hold */
export const holdLeaving = (hold) => {
  leaving = hold;
};

/** The sort the view in front reads and its state key. @param {State} s */
const sortOf = (s) => (s.view === "trash" ? "trashSort" : "sort");

/** @type {Map<string, Command>} */
const table = new Map();

/** All a guest may run: nothing until the visitors' page says what (guest.js). @type {ReadonlySet<string>} */
let guests = new Set();
/** A page's own commands, in place of the table's of the same id while no library is behind its list (`bare`). @type {ReadonlyMap<string, Command>} */
let instead = new Map();
/** @param {ReadonlySet<string>} ids @param {readonly Command[]} [own] */
export const allowGuests = (ids, own = []) => {
  guests = ids;
  instead = new Map(own.map((c) => [c.id, c]));
};

/** Whether whoever looks may run it at all, before what is in front decides. @param {State} s @param {string} id @param {string} [arg] the row it points at */
export const mayRun = (s, id, arg) => !s.away && (s.may ? s.may(id, arg) : !(s.guest || s.bare) || guests.has(id));

/** Adds commands to the table: a lazy region registers its own when it loads, before it is asked for them. @param {readonly Command[]} commands */
export function register(commands) {
  for (const c of commands) {
    const { id, when } = c;
    // The one place that holds a guest off: bars, menus, keys and taps all ask `when`.
    c.when = (s, arg) => mayRun(s, id, arg) && when(s, arg);
    table.set(id, c);
  }
}

/**
 * A region that is in takes over the command that stood in for it (pending.js), whose name and keys stay.
 * @param {string} id @param {Command["run"]} run @param {Command["when"]} [when] where only the region can tell whether it applies
 */
export function takes(id, run, when) {
  const stub = table.get(id);
  if (stub) register([{ ...stub, run, when: when ?? stub.when }]);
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
    when: (s, arg) => arg !== undefined || chosen(s).length > 0,
    run(arg, host) {
      const [id] = targets(arg);
      const item = id === undefined ? undefined : store.get().tree?.byId.get(id);
      const { view, show } = store.get();
      if (!item || view === "trash") return;
      if (show) return item.isFolder ? perform("toggle-open", item.id, host) : show(item.id);
      // A file opens in the large view, or shows its details where bloop has nothing to show of it (large.js).
      if (item.isFolder) go("files", item.id);
      else perform("large", item.id, host);
    },
  },
  // A tap on a row, and what its modifiers make of it: a click, Cmd or Ctrl click, Shift click, and a tick on its picture.
  // A chooser never replaces its ticks: with Select off a click looks (`select`).
  tap("row", (item, s, host) => {
    // On the phone a tap opens (a folder, in select mode, to carry the ticks into it).
    if (s.layout === "phone" && !s.show && s.selmode && item.isFolder && s.view !== "trash")
      return go("files", item.id);
    if (picking(s)) return flip(item.id);
    if (s.layout === "phone" || s.show) return perform("open", item.id, host);
    select([item.id]);
  }),
  tap("toggle", (item) => flip(item.id)),
  // From the anchor to the row; with no anchor, or on the phone (no Shift), a plain click.
  tap("range", (item, s, host) => {
    return s.anchor !== null && s.layout !== "phone" ? extendTo(item.id) : perform("row", item.id, host);
  }),
  // A folder's picture opens it in place, but not in Trash, where none opens; any other ticks the row, which starts a pick
  // (on the phone, select mode). A chooser's ticks and unticks with Select off too: only the row's click looks then.
  tap("pic", (item, s, host) => {
    if (choosing(s) && (s.selmode || (item.isFolder ? s.sel.has(item.id) : tickable(item)))) {
      if (s.layout === "phone") store.set({ selmode: true });
      return flip(item.id);
    }
    if (choosing(s) && !item.isFolder) return perform("row", item.id, host);
    if (item.isFolder && s.view !== "trash" && !picking(s)) return perform("toggle-open", item.id, host);
    // Where nothing can be ticked it is the row's too.
    if (!mayRun(s, "toggle", item.id)) return perform("row", item.id, host);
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
      // A found folder is a row of the results, never open in place: it opens as itself, in a session's one list where it stands.
      if (searching(s) && !s.show) return go("files", arg);
      if (searching(s)) {
        const open = new Set([...s.open, ...pathOf(s.tree, arg)]);
        return store.set({ q: "", found: null, open, focus: arg });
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
      // The sidebar has a search field of its own, so the pulled one is done.
      store.set({ pull: false, ...(s.layout === "wide" ? { sideHidden: sideShown(s) } : { sideOpen: !s.sideOpen }) });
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
      if (!arg) return;
      const sort = was.key === arg ? { key: arg, dir: -was.dir } : { key: arg, dir: 1 };
      // Shown at once; saved to the account where there is one (prefs.js, loaded with the first pick).
      store.set({ [name]: sort });
      void import("./prefs.js").then((m) => m.savePrefs({ [name]: sort }, { [name]: was }));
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
  [...table.keys()]
    .flatMap((id) => commandById(id) ?? [])
    .find((c) => c.keys.some((chord) => pressed(e, mac, chord)) && c.when(s, keyedRow(s, c.id)));

/** A command by id, for the surfaces that name it (a bar's button, a menu's row). @param {string} id */
export const commandById = (id) => (store.get().bare && instead.get(id)) || table.get(id);

/** Runs a command by id when it applies; an id no region has registered, or one that does not apply, does nothing. @param {string} id @param {string | undefined} arg @param {Host} [host] */
export function perform(id, arg, host = page.host) {
  const command = commandById(id);
  if (command?.when(store.get(), arg)) command.run(arg, host);
}

/** @param {Partial<Place>} at @returns {Place} */
const placeIn = ({ view = "files", folder = null, space = null, group = null }) => ({ view, folder, space, group });

/** Back and Forward: the view the entry recorded, else the top of All Files. @param {unknown} recorded */
export function restore(recorded) {
  const place = placeIn(/** @type {Partial<Place> | null} */ (recorded) ?? {});
  const here = placeIn(store.get());
  // The large view's own entry (large.js) is of the place in front.
  if (JSON.stringify(here) === JSON.stringify(place)) return;
  if (!leaving?.(place, () => go(place.view, placeOf(place), place.group))) return arrive(place);
  // Held: the browser has gone already, so the view still in front is put on top again.
  history.pushState(here, "", addressOf(here));
}
