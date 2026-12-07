// /files, the file manager (admin only while it is built beside /library): the page's boot. The first paint is the list of
// the folder in the address, from one read of the whole library (GET /api/library/tree); every other region loads by intent.
import { createApi } from "./core/api.js";
import { fit, layoutFor } from "./core/placement.js";
import { byId } from "./core/ui.js";
import { spreadColumns } from "./library/columns.js";
import { listen } from "./library/dispatch.js";
import { initialState, store } from "./library/files-state.js";
import { mountList } from "./library/list.js";
import { build } from "./library/tree.js";

/** A read gives up after this and counts as offline. */
const READ_MS = 15_000;
const api = createApi();

/** The folder the address names when the library has it, else the top. @param {import("./library/tree.js").Tree} tree */
function folderOf(tree) {
  const id = new URLSearchParams(location.search).get("f");
  return id && tree.all.some((i) => i.isFolder && i.id === id) ? id : null;
}

/** Reads the library and shows it; a list already shown stays while it is read again. */
async function load() {
  if (!store.get().tree) store.set({ loading: true });
  const mine = store.get().reads + 1;
  store.set({ error: null, reads: mine });
  const reply = await api.call("GET", "/api/library/tree", { timeout: READ_MS });
  // An answer older than the one shown (reads can overtake each other) is dropped, its error too.
  if (mine < store.get().read) return;
  if (!reply.ok) return store.set({ loading: false, error: reply.error });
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
  if (first) history.replaceState({ view: "files", folder: store.get().folder }, "");
}

const [main, files] = [byId("fm-main"), byId("files")];
mountList(store);
// The sidebar, dock, storage meter and keys come after the list; a key pressed before they are in waits for them.
/** @type {import("./library/commands.js").Host} */
const host = { load: () => void load(), ready: Promise.resolve() };
// The table of lazy regions loads after first paint; chrome is fetched with it, so it never waits on the table.
import("./library/chrome.js").catch(() => {});
host.ready = import("./library/regions.js")
  .then(async (regions) => (await regions.need("chrome"))?.mountChrome(store, host))
  .catch(console.error);
listen(host);
// The only writer of the layout band: the page's CSS reads it as data-layout, the store's regions as `layout`.
fit.add(main, (width) => {
  const layout = layoutFor(width);
  main.dataset.layout = layout;
  store.set({ layout });
});
fit.add(files, () => spreadColumns(files));
void load();
