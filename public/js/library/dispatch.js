// The page's events, one listener per type at the document from first paint (a key pressed before anything is focused
// still lands): a tap or key becomes a command by its `data-act` or its chord, and the command does the work.
import { commandFor, perform, restore } from "./commands.js";
import { keyedRow } from "./picks.js";
import { isMac } from "./platform.js";
import { picking, store } from "./state.js";

/** What makes something: the second click of a double click is not a second ask. */
const ONCE = new Set(["new-folder", "new-module", "folder-with"]);

/** The list's own: they move or pick in it, or open a field in it, so none acts while the large view lies over it. */
const LIST = new Set([
  "next",
  "prev",
  "extend-next",
  "extend-prev",
  "step-in",
  "step-out",
  "up",
  "open",
  "select-all",
  "find",
  "rename",
  "new-folder",
]);

/** What takes typed keys itself: a command's chord never fires from it. */
const TYPING = "input, textarea, select, [contenteditable]";

/** A visitor's row, a real link: a middle click is the browser's, a click and a key are the list's as on any other row. */
const LINK = "a.fm-row";

/** A letter or sign typed with no chord held: a command's own key, else it jumps to the name that starts with it. @param {KeyboardEvent} e */
const typed = (e) => /^\S$/u.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey;

/**
 * @param {import("./commands.js").Host} host
 * @param {{history?: boolean}} [o] `history`: Back and Forward restore the views go() recorded; off where the page owns
 *   its history (a chooser's)
 */
export function listen(host, { history: restores = true } = {}) {
  let loaded = false;
  void host.ready.then(() => {
    loaded = true;
  });
  /** What a key is, when it is anything: its command, else a jump. @param {KeyboardEvent} e */
  const press = (e) => {
    // An open dialog has the keys to itself. The large view shows the item in front, so the commands still act on it, but
    // not the list's own, and Escape is the view's: it closes it.
    const top = [...document.querySelectorAll("dialog:modal")].at(-1);
    if (top && (e.key === "Escape" || !top.matches(".fm-large"))) return false;
    const command = commandFor(e, store.get(), isMac);
    if (top && (command ? LIST.has(command.id) : typed(e))) return false;
    // In a session's list Space, and Enter where no name can be changed, press the row.
    const opens = !command && !!store.get().show && (e.key === "Enter" || e.key === " ");
    if (command) perform(command.id, keyedRow(store.get(), command.id), host);
    else if (opens) perform("open", undefined, host);
    else if (typed(e)) perform("jump", e.key, host);
    return !!command || opens || typed(e);
  };
  /** The row the first click of a pair landed on: a menu that the first one closed leaves a row under the second. @type {Element | null | undefined} */
  let first;
  /** What was ticked before that click. @type {ReadonlySet<string>} */
  let ticks = new Set();
  /** Where one click opens a row, the second of a pair is nobody's: it would land on what the first one opened. A folder that
   *  opened in place is still under it, so every press on one counts. @param {MouseEvent} e */
  const spare = (e) => {
    const s = store.get();
    if (e.detail < 2 || !first || !(s.layout === "phone" || s.show) || picking(s)) return;
    const row = e.target instanceof Element ? e.target.closest(".fm-row[aria-expanded]") : null;
    if (row && /** @type {HTMLElement} */ (row).dataset.id === /** @type {HTMLElement} */ (first).dataset.id) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  document.addEventListener("mousedown", spare, true);
  document.addEventListener("click", spare, true);
  document.addEventListener("click", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const act = target?.closest("[data-act]");
    const row = target?.closest(".fm-row");
    const id = row instanceof HTMLElement ? row.dataset.id : undefined;
    if (e.detail < 2) [first, ticks] = [row, store.get().sel];
    if (row?.matches(LINK)) e.preventDefault();
    if (act instanceof HTMLElement) {
      if (e.detail > 1 && ONCE.has(act.dataset.act ?? "")) return;
      return perform(act.dataset.act ?? "", act.dataset.arg ?? act.dataset.id ?? id, host);
    }
    // Shift reaches from the anchor, Cmd or Ctrl joins the pick, else the row is the one selected.
    if (id && !target?.closest("input"))
      perform(e.shiftKey ? "range" : e.metaKey || e.ctrlKey ? "toggle" : "row", id, host);
  });
  document.addEventListener("dblclick", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const row = target?.closest(".fm-row");
    const s = store.get();
    if (!(row instanceof HTMLElement) || s.layout === "phone" || s.show) return;
    if (target?.closest("button, input, .fm-pic")) return;
    if (first !== undefined && first !== row) return;
    // While Select is on a folder alone opens (in a chooser a file says how: phone/choose.js), the ticks as before the two clicks.
    const opens = s.selmode && s.view !== "trash" && s.tree?.byId.get(row.dataset.id ?? "")?.isFolder;
    if (opens) store.set({ sel: ticks });
    if (!picking(s) || opens) perform("open", row.dataset.id, host);
  });
  document.addEventListener("keydown", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    // An open menu has every key, also those it does nothing with.
    if (e.defaultPrevented || target?.closest(TYPING) || target?.closest('[role="menu"]')) return;
    // Outside a session's list the keys are the slides'.
    if (store.get().show && !target?.closest("#fm-main")) return;
    // A button or link in focus is what Enter and Space press.
    if (e.key === "Enter" && target instanceof HTMLElement && target.matches(LINK)) {
      e.preventDefault();
      // On a Mac the key renames, which no visitor can: it opens here too, as on any link.
      if (isMac) return perform("open", target.dataset.id, host);
    } else if ((e.key === "Enter" || e.key === " ") && target?.closest("button, a:not(.fm-row)")) return;
    // A film or a sound in focus is played by its own keys.
    if (!e.metaKey && !e.ctrlKey && target?.closest("video, audio")) return;
    // A letter or sign typed alone acts only in the list (WCAG 2.1.4).
    if (typed(e) && !target?.closest("#list")) return;
    // Selected words own Cmd/Ctrl+C and X: the browser copies them, not the selected files.
    if ((e.metaKey || e.ctrlKey) && /^[cx]$/i.test(e.key) && !getSelection()?.isCollapsed) return;
    // A key no command has yet may be one a region registers after first paint: it is read again once they are in.
    if (loaded || commandFor(e, store.get(), isMac)) {
      if (press(e)) e.preventDefault();
    } else void host.ready.then(() => press(e));
  });
  if (restores) addEventListener("popstate", (e) => restore(e.state));
}
