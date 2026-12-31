// The file manager's one store: what the library holds, which view is open, what is selected and which layout band the
// page's CSS drew. A region subscribes to the keys it reads and paints when one of them changes; nothing else holds
// page state.
/** @import {Sort, Tree, View} from "./tree.js" */
import { tickable } from "./tree.js";

/**
 * @typedef {{answer: any, tree: Tree | null, loading: boolean, error: string | null, view: View["name"], folder: string | null,
 *   space: "page" | null,
 *   group: string | null, sel: ReadonlySet<string>, anchor: string | null, focus: string | null,
 *   multi: boolean, selmode: boolean, open: ReadonlySet<string>, sort: Sort, trashSort: Sort, cols: string[],
 *   layout: string, sideOpen: boolean, sideHidden: boolean, paneOn: boolean, now: number, pins: string[], types: string[],
 *   preselected: string[], shut: ReadonlySet<string>, docked: ReadonlySet<string>, q: string, found: readonly string[] | null, pull: boolean,
 *   slide: Readonly<Record<string, number>>, large: string | null, carrying?: boolean, dragged?: readonly string[],
 *   moving?: {ids: readonly string[], from: string | null} | null, reads: number, read: number,
 *   sent?: Readonly<Record<string, number>>, batch?: number | null, some?: ReadonlySet<string>, heldLine?: string, dress?: (row: any, it: import("./tree.js").Item) => void, waits?: ReadonlyMap<string, string>, chooser: boolean, bare: boolean, keeps?: boolean, away: boolean, kept: {sel: ReadonlySet<string>, selmode: boolean} | null, acts?: (id: string) => any[], present?: (id: string) => void, show?: (id: string) => void, may?: (id: string, arg?: string) => boolean, act?: any, guest: boolean, signedIn: boolean, rootName?: string, peek: string | null, mine: ReadonlySet<string>}} State
 *   `space`: "page" while the folder in view is on Your Page (tree.js `placeOf` names the place);
 *   `reads`: how many reads of the library have been sent; `read`: the number of the one `answer` is from (a write's edit
 *   stays drawn until a read sent after the write finished has come in);
 *   `carrying`: rows are being dragged, so the sidebar shows Pinned and Trash to drop them on (unset until a drag); `dragged`: those rows, while a drop is carried out;
 *   `moving`: Move is choosing where `ids` go, from the folder `from` (unset until a Move);
 *   `sent`: how far each file on its way up is (0 to 1, by row id; unset until the first upload), apart from the tree so
 *   a percent repaints in place; `batch`: how far all of them are together, the saved ones too (null: none on its way);
 *   `pins`, `types`: the sidebar's pinned ids and the order of its types, as the account saved them (an empty `types` is
 *   the default order); `preselected`: the ids the phone's list comes ticked with; `shut`: the sidebar sections folded away; `docked`: the add actions the sidebar holds, so the
 *   dock leaves them out; `q`: what the search field holds; `found`: the ids it finds, best first (null while not
 *   searching, which is also while search.js is not yet in); `pull`: the search field above the list is pulled down; `slide`:
 *   the page each paged item shows (0-based, by id; none is the first); `large`: the item the large view shows;
 *   `chooser`: the list is another page's file chooser (the phone's): `sel` is its ticks, always shown, and the page owns
 *   the address and history; `bare`: no library is behind that list (a guest's, a demo's), so what changes one is not offered; `keeps`: that page keeps folders and links itself, for its session (phone/session-library.js);
 *   `away`: that page shows something else now, so no key, paste or tap reaches the list; `kept`: its ticks while Trash is in view, which has a selection of its own; `acts`: what a row's menu holds there
 *   besides; `present`: what Present in the large view does there; `show`: what a press on a file does in a session's list, which
 *   puts it on the screen at every width and so has no sidebar, pane or large view; `may`: what that list may run, row by row;
 *   `act`: the page's own act, in the bar of a phone; `guest`: the list is a public page's, read only, all else as in
 *   the Library (commands.js GUEST says what a guest may run); `signedIn`: that guest has a Library of their own to save into;
 *   `rootName`: what the top is called there;
 *   `waits`: what a row of Your Page says it waits for, by id (page-space.js; unset until it is read);
 *   `heldLine`: its words for a file that is not prepared today; `dress`: what it adds to each row drawn; `peek`: the row the chooser's pane previews, apart from the ticks; `some`: the chooser's folders with only some of
 *   their files ticked (unset in the Library); `mine`: the rows the
 *   chooser's page added itself, the only ones with a "more" button on the phone
 */

/** @returns {State} what a new account sees, and what a saved preference falls back to */
export const initialState = () => ({
  answer: null,
  reads: 0,
  read: 0,
  tree: null,
  loading: true,
  error: null,
  view: "files",
  folder: null,
  space: null,
  group: null,
  sel: new Set(),
  anchor: null,
  focus: null,
  multi: false,
  selmode: false,
  open: new Set(),
  sort: { key: "name", dir: 1 },
  trashSort: { key: "days", dir: -1 },
  cols: ["mod", "size"],
  layout: "wide",
  sideOpen: false,
  sideHidden: false,
  paneOn: true,
  now: 0,
  pins: [],
  types: [],
  preselected: [],
  shut: new Set(),
  docked: new Set(),
  q: "",
  found: null,
  pull: false,
  slide: {},
  large: null,
  chooser: false,
  bare: false,
  away: false,
  kept: null,
  guest: false,
  signedIn: false,
  peek: null,
  mine: new Set(),
});

/** A pass that sets state again gets another, up to this many: a region that never settles is a bug, not a loop. */
const PASSES_MAX = 8;

/**
 * Keyed subscriptions over one state object. `set` merges a patch and marks the keys whose value changed (compared by
 * identity: a Set or a list is replaced, never edited); the subscriptions whose keys changed run once, in the order
 * they subscribed, after the current task. `flush` runs them now, for the few places that read the page they just changed.
 *
 * Another list may be laid in front of the library (`lay`: a session's, phone/session-list.js): the keys it brings are its own
 * and all else is shared. `behind` is the same store as the library has it all the while, for what keeps the library
 * (its read, writes and uploads); with nothing in front the two are one.
 * @param {State} initial
 */
export function createStore(initial) {
  let state = initial;
  /** The library's own values of the keys the list in front brought. @type {Partial<State> | null} */
  let parked = null;
  /** @type {{keys: readonly (keyof State)[], run: (state: State) => void, back: boolean}[]} */
  const subs = [];
  /** What changed in front, and behind. @type {[Set<keyof State>, Set<keyof State>]} */
  let dirty = [new Set(), new Set()];
  let queued = false;
  const whole = () => (parked ? { ...state, ...parked } : state);
  const changes = () => dirty[0].size + dirty[1].size > 0;

  function flush() {
    queued = false;
    for (let pass = 0; changes() && pass < PASSES_MAX; pass++) {
      const [front, back] = dirty;
      dirty = [new Set(), new Set()];
      for (const sub of subs)
        if (sub.keys.some((k) => (sub.back ? back : front).has(k))) sub.run(sub.back ? whole() : state);
    }
    dirty = [new Set(), new Set()];
  }
  function soon() {
    if (!changes() || queued) return;
    queued = true;
    queueMicrotask(flush);
  }

  /** @param {Partial<State>} patch @param {boolean} [back] */
  function set(patch, back = false) {
    /** @type {Partial<State>[]} */
    const [mine = {}, theirs = {}] = [{}, {}];
    for (const [key, value] of /** @type {[keyof State, unknown][]} */ (Object.entries(patch))) {
      const apart = !!parked && key in parked;
      Object.assign(back && apart ? theirs : mine, { [key]: value });
      if (Object.is((back && apart ? parked : state)?.[key], value)) continue;
      if (!(back && apart)) dirty[0].add(key);
      if (back || !apart) dirty[1].add(key);
    }
    state = { ...state, ...mine };
    if (parked) parked = { ...parked, ...theirs };
    soon();
  }
  /** @param {boolean} back @returns {(keys: readonly (keyof State)[], run: (state: State) => void) => void} */
  const on = (back) => (keys, run) => void subs.push({ keys, run, back });

  return {
    get: () => state,
    set: (/** @type {Partial<State>} */ patch) => set(patch),
    on: on(false),
    flush,
    behind: { get: whole, set: (/** @type {Partial<State>} */ patch) => set(patch, true), on: on(true), flush },
    /**
     * Puts a list in front by the keys that are its own, or (null) takes it away; answers what those keys held, so the list
     * comes back as it was left.
     * @param {Partial<State> | null} face @returns {Partial<State> | null}
     */
    lay(face) {
      const pick = (/** @type {Partial<State>} */ keys, /** @type {State} */ from) =>
        Object.fromEntries(Object.keys(keys).map((k) => [k, from[/** @type {keyof State} */ (k)]]));
      const was = parked && pick(parked, state);
      const next = { ...parked, ...face };
      parked = face && pick(face, whole());
      for (const [key, value] of /** @type {[keyof State, unknown][]} */ (Object.entries(next)))
        if (!Object.is(state[key], value)) dirty[0].add(key);
      state = { ...state, ...next };
      soon();
      return was;
    },
  };
}

/** @typedef {ReturnType<typeof createStore>["behind"]} Keeper what a keeper of the library asks of the store */

export const store = createStore(initialState());
/** The library, whatever list is in front of it. */
export const { behind } = store;

/**
 * Every item Preselect's marks hold for. None until marks.js puts its own here: it is fetched with the first answer that has
 * marks (read.js), before that is drawn, else with the sidebar and the bars.
 * @type {{covered: (tree: State["tree"], marks: Iterable<string>) => ReadonlySet<string>}}
 */
export const marked = { covered: () => new Set() };

/** The keys the list repaints its rows on; an open name field goes back into its row after each (rename.js). */
export const REPAINTS = /** @type {const} */ ([
  "tree",
  "loading",
  "error",
  "view",
  "folder",
  "space",
  "group",
  "found",
  "sort",
  "trashSort",
  "cols",
  "open",
  "waits",
  "bare",
]);

/** Whether what is ticked is what a chooser presents: everywhere but in Trash, which selects as in the Library. @param {State} s */
export const choosing = (s) => s.chooser && s.view !== "trash";

/** Whether a row is dimmed: a file that is not ready, or where files are chosen one no screen can show. @param {State} s @param {import("./tree.js").Item | undefined} it */
export const dimmed = (s, it) => !!it && (choosing(s) ? !tickable(it) : it.status !== "ready");

/** Tick boxes and the selection bar show only while picking: a tick, Cmd or Shift, a marquee, the phone's Select, or always in a chooser. @param {State} s */
export const picking = (s) => s.selmode || (!choosing(s) && s.multi && s.sel.size > 0);

/** Search results are in front of the list: one order (best first), no folder opens in place. @param {State} s */
export const searching = (s) => s.found !== null;

/** Whether the sidebar is on show: the wide layout keeps it unless it was hidden, a narrower one only while opened. @param {State} s */
export const sideShown = (s) => !s.guest && !s.show && (s.layout === "wide" ? !s.sideHidden : s.sideOpen);

/** The sidebar floating over the list, opened: a key or a tap outside closes it before anything else. @param {State} s */
export const sideFloating = (s) => s.layout !== "wide" && s.sideOpen;
