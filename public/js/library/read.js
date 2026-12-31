// The read of the whole library (GET /api/library/tree) that the library's first paint waits on: started before any region is
// fetched, repeated when the network comes back, and a signed-out answer goes to sign-in.

import { dressModules } from "../core/module-look.js";
import { initialState } from "./state.js";
import { build, PAGE } from "./tree.js";
import { localDayStart } from "./when.js";

/** The page's window; this file is type-checked without the DOM library, as the tests import it. @type {any} */
const g = globalThis;

/** A read gives up after this and counts as offline. */
const READ_MS = 15_000;

/** A sign-in takes no longer address to come back to (NEXT_MAX, contract/requests-signin.ts). */
const BACK_MAX = 1790;

/** The session ended: to Log In, and back to this very page. */
export function signInAgain() {
  const { pathname, search } = g.location;
  g.location.assign(`/signin?next=${pathname}${search.length < BACK_MAX ? encodeURIComponent(search) : ""}`);
}

/** The place the address names when the library has it, else the top of its space. @param {import("./tree.js").Tree} tree */
function placeNamed(tree) {
  const query = new URLSearchParams(g.location.search);
  const id = query.get("f");
  const it = id ? tree.byId.get(id) : undefined;
  if (it?.isFolder && !tree.trash.includes(it)) return { folder: it.id, space: it.space ?? null };
  return { folder: null, space: query.get("space") === PAGE ? PAGE : null };
}

/**
 * Starts the first read and returns the function that reads again; a list already shown stays while it is read again.
 * Reads never overlap: who asks while one is under way shares the next, as that one may not have what changed meanwhile.
 * @param {{call: (method: "GET", path: string, options: {timeout: number, headers: Record<string, string>}) =>Promise<any>}} api
 * @param {import("./state.js").Keeper} store
 * @param {() => Promise<unknown>} [withRows] loads what a row does when it is pressed: asked for beside the read, and no
 *   row or Try Again is drawn before it is in, or has failed (the page says so)
 */
export function mountRead(api, store, withRows = async () => {}) {
  /** @type {Promise<void> | null} */
  let next = null;
  /** @type {Promise<void>} */
  let under = Promise.resolve();
  const load = () => {
    next ??= under = under
      .catch(() => {})
      .then(() => {
        next = null;
        return read();
      });
    return next;
  };
  /** The last answer that came whole, and its ETag, by which the server says that nothing changed since. @type {any} */
  let held = null;
  let tag = "";
  async function read() {
    const before = store.get();
    const mine = before.reads + 1;
    store.set({ error: null, reads: mine, loading: !before.tree });
    const asked = api.call("GET", "/api/library/tree", {
      timeout: READ_MS,
      headers: tag ? { "If-None-Match": tag } : {},
    });
    const [reply] = await Promise.all([asked, withRows().catch(() => {})]);
    if (!reply.ok) {
      // The address holds a folder, or what a public page's Save to Library asked for.
      if (reply.status === 401 && !store.get().chooser) return signInAgain();
      // Rows already on show stay, whatever failed: the write that asked says so, and the next read mends them.
      const kept = reply.status !== 401 && store.get().tree;
      return store.set({ loading: false, error: kept ? null : reply.error });
    }
    const now = Date.now();
    const drawn = store.get();
    if (reply.status !== 304) [held, tag] = [reply.value, reply.headers.get("ETag")];
    // Nothing is new, and what is drawn is that answer as it reads today: the list stands. With a write's edit over it, or
    // on another day, it is drawn again.
    else if (drawn.tree && drawn.answer === held && localDayStart(drawn.now) === localDayStart(now))
      return store.set({ read: mine });
    const { sort, trashSort, cols, pins, types, preselected } = { ...initialState(), ...held.prefs };
    // What this library's rows need beyond every library's comes before they are drawn, so nothing on them turns up late.
    await Promise.all([
      dressModules([...held.files, ...held.trash.files]),
      preselected.length ? import("./marks.js").catch(() => null) : null,
    ]);
    const at = store.get();
    const tree = build(held, now);
    // A chooser's page owns its address and what Back does.
    const first = at.tree === null && !at.chooser;
    store.set({
      answer: held,
      read: mine,
      tree,
      now,
      loading: false,
      // A sort picked while this read was on its way is newer than its answer.
      sort: at.sort === before.sort ? sort : at.sort,
      trashSort: at.trashSort === before.trashSort ? trashSort : at.trashSort,
      cols,
      pins,
      types,
      preselected,
      ...(first ? placeNamed(tree) : {}),
    });
    if (first) g.history.replaceState({ view: "files", folder: store.get().folder, space: store.get().space }, "");
  }
  g.addEventListener("online", () => void load());
  void load();
  return load;
}
