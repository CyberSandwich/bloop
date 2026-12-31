// The Worker puts this first in the head of a page asked for with `?state=<id>` under DEV_LOCAL (src/worker/pages.ts), so
// it runs before the page's own module scripts: it stubs the network and storage and the real modules boot unchanged.

// First: it pins the clock, which the fixtures read as they load.
import "./metrics.js";
import { STATES } from "./fixtures.js";
import { busy } from "./metrics.js";
import { walk } from "./steps.js";
import { installStubs } from "./stubs.js";

const query = new URLSearchParams(location.search);
const state = STATES.find((s) => s.id === query.get("state"));
if (state) {
  // What the page reads from its address (`mode=demo`, the phone's `c`) comes with the state, however the page was opened.
  for (const [key, value] of new URLSearchParams(state.search)) query.set(key, value);
  history.replaceState(null, "", `${location.pathname}?${query}${location.hash}`);
  const address = location.pathname + location.search + location.hash;
  // A state that fixes its own moment (the library's ages are before it) runs at it, whatever `?now=` pinned.
  if (state.clock) Date.now = () => state.clock;
  installStubs(window, state);
  // The camera is the state's too, never this computer's.
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: state.camera });
  // What the page reads before any request (a URL fragment, a browser setting) a fixture sets itself.
  state.before?.();
  // The Screen is fitted to its address, so it is judged with the one people see and not this server's longer one.
  const site = document.getElementById("typed-site");
  const live = () => {
    if (site?.textContent?.startsWith(location.host)) site.textContent = "bloop.here/code";
  };
  if (site) new MutationObserver(live).observe(site, { childList: true });
  // The phone takes its code out of the address as it boots; once every module has run, the address is put back, so a
  // reload shows the same state.
  addEventListener("load", () => history.replaceState(null, "", address));
  // The page boots after this module; its steps wait for what they touch.
  // The library page swaps its Help link for the Mode menu; the menu's code loads for no other page.
  if (state.surface === "library") import("./modes.js").then((m) => m.mount(state));
  busy(new Promise((go) => setTimeout(go, 0)).then(() => walk(state.steps ?? [])));
  // The other of two looks, where one is still to be chosen.
  if (query.has("flip")) addEventListener("load", () => import("./flips.js").then((m) => m.flip(state.id)));
}

// In a frame of same.js's, which compares two pages.
if (parent !== window && /** @type {any} */ (parent).sameAsked) void import("./same.js");
