// /library, the file manager: the page's boot. The first paint is the list of
// the folder in the address, from one read of the whole library (GET /api/library/tree); every other region loads by intent.
import { createApi } from "./core/api.js";
import { fit, layoutFor } from "./core/placement.js";
import { byId } from "./core/ui.js";
import { spreadColumns } from "./library/columns.js";
import { listen } from "./library/dispatch.js";
import { mountList } from "./library/list.js";
import { mountRead } from "./library/read.js";
import { store } from "./library/state.js";

const api = createApi();

const [main, files] = [byId("fm-main"), byId("files")];
mountList(store);
// The library is asked for before the regions are fetched, so the rows wait on nothing but the network.
const load = mountRead(api, store);
// The sidebar, dock, storage meter and keys come after the list; a key pressed before they are in waits for them.
/** @type {import("./library/commands.js").Host} */
const host = { load: () => void load(), ready: Promise.resolve() };
// The table of lazy regions loads after first paint; chrome is fetched with it, so it never waits on the table.
import("./library/chrome.js").catch(() => {});
host.ready = import("./library/regions.js")
  .then(async (regions) => (await regions.need("chrome")).mountChrome(store, host))
  .catch((error) => {
    console.error(error);
    // Not awaited: a key pressed meanwhile is not held for the toast.
    void Promise.all([import("./core/toast.js"), import("./core/did-not-load.js")]).then(([t, d]) =>
      t.toast(d.didntLoad("Toolbar")),
    );
  });
listen(host);
// The only writer of the layout band: the page's CSS reads it as data-layout, the store's regions as `layout`.
fit.add(main, (width) => {
  const layout = layoutFor(width);
  main.dataset.layout = layout;
  store.set({ layout });
});
fit.add(files, () => spreadColumns(files));
