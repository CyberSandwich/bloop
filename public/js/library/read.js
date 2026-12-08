// The read of the whole library (GET /api/library/tree) that the library's first paint waits on: started before any region is
// fetched, repeated when the network comes back, and a signed-out answer goes to sign-in.

import { initialState } from "./files-state.js";
import { build } from "./tree.js";

/** The page's window; this file is type-checked without the DOM library, as the tests import it. @type {any} */
const g = globalThis;

/** A read gives up after this and counts as offline. */
const READ_MS = 15_000;

/** The folder the address names when the library has it, else the top. @param {import("./tree.js").Tree} tree */
function folderOf(tree) {
  const id = new URLSearchParams(g.location.search).get("f");
  return id && tree.all.some((i) => i.isFolder && i.id === id) ? id : null;
}

/**
 * Starts the first read and returns the function that reads again; a list already shown stays while it is read again.
 * @param {{call: (method: "GET", path: string, options: {timeout: number}) => Promise<any>}} api
 * @param {ReturnType<typeof import("./files-state.js").createStore>} store
 */
export function mountRead(api, store) {
  async function load() {
    if (!store.get().tree) store.set({ loading: true });
    const mine = store.get().reads + 1;
    store.set({ error: null, reads: mine });
    const reply = await api.call("GET", "/api/library/tree", { timeout: READ_MS });
    // An answer older than the one shown (reads can overtake each other) is dropped, its error too.
    if (mine < store.get().read) return;
    if (!reply.ok) {
      if (reply.status === 401) return g.location.assign("/signin?next=/library");
      return store.set({ loading: false, error: reply.error });
    }
    const now = Date.now();
    const tree = build(reply.value, now);
    const [prefs, base] = [reply.value.prefs, initialState()];
    const first = store.get().tree === null;
    store.set({
      answer: reply.value,
      read: mine,
      tree,
      now,
      loading: false,
      sort: prefs.sort ?? base.sort,
      trashSort: prefs.trashSort ?? base.trashSort,
      cols: prefs.cols ?? base.cols,
      pins: prefs.pins ?? base.pins,
      types: prefs.types ?? base.types,
      ...(first ? { folder: folderOf(tree) } : {}),
    });
    if (first) g.history.replaceState({ view: "files", folder: store.get().folder }, "");
  }
  g.addEventListener("online", () => void load());
  void load();
  return load;
}
