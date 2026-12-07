// The page's events, one listener per type at the document from first paint (a key pressed before anything is focused
// still lands): a tap or key becomes a command by its `data-act` or its chord, and the command does the work.
import { commandFor, perform, restore } from "./commands.js";
import { store } from "./files-state.js";

const isMac = /mac|iphone|ipad/i.test(/** @type {any} */ (navigator).userAgentData?.platform ?? navigator.platform);
/** What takes typed keys itself: a command's chord never fires from it. */
const TYPING = "input, textarea, select, [contenteditable]";

/** @param {import("./commands.js").Host} host */
export function listen(host) {
  document.addEventListener("click", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const act = target?.closest("[data-act]");
    const row = target?.closest(".fm-row");
    const id = row instanceof HTMLElement ? row.dataset.id : undefined;
    if (act instanceof HTMLElement)
      return perform(act.dataset.act ?? "", act.dataset.arg ?? act.dataset.id ?? id, host);
    if (id && !target?.closest("input")) perform("select", id, host);
  });
  document.addEventListener("dblclick", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const row = target?.closest(".fm-row");
    if (row instanceof HTMLElement && !target?.closest("button, input, .fm-pic")) perform("open", row.dataset.id, host);
  });
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || (e.target instanceof Element && e.target.closest(TYPING))) return;
    const command = commandFor(e, store.get(), isMac);
    if (!command) return;
    e.preventDefault();
    perform(command.id, undefined, host);
  });
  addEventListener("popstate", (e) => restore(e.state));
}
