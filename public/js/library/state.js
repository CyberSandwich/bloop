// The file manager's one store: what the library holds, which view is open, what is selected and which layout band the
// page's CSS drew. A region subscribes to the keys it reads and paints when one of them changes; nothing else holds
// page state.
/** @import {Sort, Tree, View} from "./tree.js" */

/**
 * @typedef {{answer: any, tree: Tree | null, loading: boolean, error: string | null, view: View["name"], folder: string | null,
 *   group: string | null, sel: ReadonlySet<string>, anchor: string | null, focus: string | null,
 *   multi: boolean, selmode: boolean, open: ReadonlySet<string>, sort: Sort, trashSort: Sort, cols: string[],
 *   layout: string, sideOpen: boolean, sideHidden: boolean, paneOn: boolean, now: number, pins: string[], types: string[],
 *   shut: ReadonlySet<string>, docked: ReadonlySet<string>, q: string, found: readonly string[] | null, pull: boolean,
 *   slide: Readonly<Record<string, number>>, large: string | null, carrying?: boolean,
 *   moving?: {ids: readonly string[], from: string | null} | null, reads: number, read: number,
 *   sent?: Readonly<Record<string, number>>, some?: ReadonlySet<string>, cap?: number, heldLine?: string, chooser: boolean, peek: string | null, mine: ReadonlySet<string>}} State
 *   `reads`: how many reads of the library have been sent; `read`: the number of the one `answer` is from (a write's edit
 *   stays drawn until a read sent after the write finished has come in);
 *   `carrying`: rows are being dragged, so the sidebar shows Pinned and Trash to drop them on (unset until a drag);
 *   `moving`: Move is choosing where `ids` go, from the folder `from` (unset until a Move);
 *   `sent`: how far each file on its way up is (0 to 1, by row id; unset until the first upload), apart from the tree so
 *   a percent repaints in place;
 *   `pins`, `types`: the sidebar's pinned ids and the order of its types, as the account saved them (an empty `types` is
 *   the default order); `shut`: the sidebar sections folded away; `docked`: the add actions the sidebar holds, so the
 *   dock leaves them out; `q`: what the search field holds; `found`: the ids it finds, best first (null while not
 *   searching, which is also while search.js is not yet in); `pull`: the search field above the list is pulled down; `slide`:
 *   the page each paged item shows (0-based, by id; none is the first); `large`: the item the large view shows;
 *   `chooser`: the list is another page's file chooser (the phone's): `sel` is its ticks, always shown, and the page owns
 *   the address and history; `cap`: the largest file the chooser's page
 *   may add, in bytes; `heldLine`: its words for a file that is not prepared today; `peek`: the row the chooser's pane previews, apart from the ticks; `some`: the chooser's folders with only some of
 *   their files ticked (unset in the Library); `mine`: the rows the
 *   chooser's page added itself, the only ones with a "more" button there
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
  shut: new Set(),
  docked: new Set(),
  q: "",
  found: null,
  pull: false,
  slide: {},
  large: null,
  chooser: false,
  peek: null,
  mine: new Set(),
});

/** A pass that sets state again gets another, up to this many: a region that never settles is a bug, not a loop. */
const PASSES_MAX = 8;

/**
 * Keyed subscriptions over one state object. `set` merges a patch and marks the keys whose value changed (compared by
 * identity: a Set or a list is replaced, never edited); the subscriptions whose keys changed run once, in the order
 * they subscribed, after the current task. `flush` runs them now, for the few places that read the page they just changed.
 * @param {State} initial
 */
export function createStore(initial) {
  let state = initial;
  /** @type {{keys: readonly (keyof State)[], run: (state: State) => void}[]} */
  const subs = [];
  /** @type {Set<keyof State>} */
  let dirty = new Set();
  let queued = false;

  function flush() {
    queued = false;
    for (let pass = 0; dirty.size > 0 && pass < PASSES_MAX; pass++) {
      const changed = dirty;
      dirty = new Set();
      for (const sub of subs) if (sub.keys.some((k) => changed.has(k))) sub.run(state);
    }
    dirty.clear();
  }

  return {
    get: () => state,
    /** @param {Partial<State>} patch */
    set(patch) {
      for (const [key, value] of /** @type {[keyof State, unknown][]} */ (Object.entries(patch))) {
        if (!Object.is(state[key], value)) dirty.add(key);
      }
      state = { ...state, ...patch };
      if (dirty.size > 0 && !queued) {
        queued = true;
        queueMicrotask(flush);
      }
    },
    /** @param {readonly (keyof State)[]} keys @param {(state: State) => void} run */
    on(keys, run) {
      subs.push({ keys, run });
    },
    flush,
  };
}

export const store = createStore(initialState());

/** The keys the list repaints its rows on; an open name field goes back into its row after each (rename.js). */
export const REPAINTS = /** @type {const} */ ([
  "tree",
  "loading",
  "error",
  "view",
  "folder",
  "group",
  "found",
  "sort",
  "trashSort",
  "cols",
  "open",
]);

/** Tick boxes and the selection bar show only while picking: a tick, Cmd or Shift, a marquee, the phone's Select, or always in a chooser. @param {State} s */
export const picking = (s) => s.chooser || s.selmode || (s.multi && s.sel.size > 0);

/** Search results are in front of the list: one order (best first), no folder opens in place. @param {State} s */
export const searching = (s) => s.found !== null;

/** Whether the sidebar is on show: the wide layout keeps it unless it was hidden, a narrower one only while opened. @param {State} s */
export const sideShown = (s) => (s.layout === "wide" ? !s.sideHidden : s.sideOpen);

/** Whether the search field stands above the list: pulled down or with a query in it, and no sidebar in sight has it. A
 * chooser has no sidebar. @param {State} s */
export const searchAbove = (s) => (s.pull || s.q !== "") && (s.chooser || s.layout === "phone" || !sideShown(s));

/** The sidebar floating over the list, opened: a key or a tap outside closes it before anything else. @param {State} s */
export const sideFloating = (s) => s.layout !== "wide" && s.sideOpen;
