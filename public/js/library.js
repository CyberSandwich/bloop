// /library, the file manager: the page's boot. The first paint is the list's frame, then the list of
// the folder in the address, from one read of the whole library (GET /api/library/tree); every other region loads by intent.
import { createApi } from "./core/api.js";
import { byId } from "./core/dom.js";
import { mountRead } from "./library/read.js";
import { mountShell } from "./library/shell.js";
import { store } from "./library/state.js";

const api = createApi();

/** What taps and keys do: it comes beside the library's read, and no row is drawn before it. By name, so all its files come in one round trip. */
const loadActs = () =>
  Promise.all([
    import("./library/dispatch.js"),
    import("./library/commands.js"),
    import("./library/platform.js"),
    import("./library/range.js"),
  ]);

// The library is asked for before the regions are fetched, so the rows wait on nothing but the network.
const load = mountRead(api, store, loadActs);
// The sidebar, dock, storage meter and keys come after the list; a key pressed before they are in waits for them.
/** @type {import("./library/commands.js").Host} */
const host = { load, ready: Promise.resolve() };
const dispatch = loadActs().then(([acts]) => acts);
const acts = mountShell(store, host, byId("fm-main"), byId("files"), dispatch);
// The table of lazy regions loads after first paint; chrome is fetched with it, so it never waits on the table.
import("./library/chrome.js").catch(() => {});
host.ready = import("./library/regions.js")
  .then(async (regions) => {
    const chrome = regions.need("chrome");
    await acts;
    (await chrome).mountChrome(store, host);
  })
  .catch(async (error) => {
    console.error(error);
    const thing = await acts.then(
      () => "Toolbar",
      () => "Library",
    );
    // Not awaited: a key pressed meanwhile is not held for the toast.
    void Promise.all([import("./core/toast.js"), import("./core/did-not-load.js")]).then(([t, d]) =>
      t.toast(d.didntLoad(thing)),
    );
  });
