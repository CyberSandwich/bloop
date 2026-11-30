// The Worker puts this first in the head of a page asked for with `?state=<id>` under DEV_LOCAL (src/worker/pages.ts), so
// it runs before the page's own module scripts: it stubs the network and storage and the real modules boot unchanged.
import { STATES } from "./fixtures.js";
import { walk } from "./steps.js";
import { installStubs } from "./stubs.js";

const address = location.pathname + location.search;
const state = STATES.find((s) => s.id === new URLSearchParams(location.search).get("state"));
if (state) {
  installStubs(window, state);
  // The phone takes its code out of the address as it boots; once every module has run, the address is put back, so a
  // reload shows the same state.
  addEventListener("load", () => history.replaceState(null, "", address));
  // The page boots after this module; its steps wait for what they touch.
  setTimeout(() => walk(state.steps ?? []), 0);
}
