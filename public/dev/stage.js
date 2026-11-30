// Imported by a page itself (s, a, library) when states.js has marked the tab: it stubs the network and storage before
// the page's own code boots, so the real modules run unchanged. Dev only: /dev/ is served under DEV_LOCAL alone.
import { STATES } from "./fixtures.js";
import { walk } from "./steps.js";
import { installStubs, MARK } from "./stubs.js";

const state = STATES.find((s) => s.id === sessionStorage.getItem(MARK));
if (state) {
  installStubs(window, state);
  // installStubs starts storage clean; the mark stays, so a reload shows the same state.
  sessionStorage.setItem(MARK, state.id);
  // The query a page reads on load (`mode`); the claim's code was taken from the address when the page loaded.
  const query = new URLSearchParams(state.search);
  query.delete("c");
  query.set("state", state.id);
  history.replaceState(null, "", `/dev/states.html?${query}`);
  // The page boots after this module; its steps wait for what they touch.
  setTimeout(() => walk(state.steps ?? []), 0);
}
