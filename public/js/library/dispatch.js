// The page's events, one listener per type at the document from first paint (a key pressed before anything is focused
// still lands): a tap or key becomes a command by its `data-act` or its chord, and the command does the work.
import { commandFor, perform, restore } from "./commands.js";
import { isMac } from "./platform.js";
import { picking, store } from "./state.js";

/** What takes typed keys itself: a command's chord never fires from it. */
const TYPING = "input, textarea, select, [contenteditable]";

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
    // Escape is its own: it closes it.
    const top = [...document.querySelectorAll("dialog:modal")].at(-1);
    if (top && (e.key === "Escape" || !top.matches(".fm-large"))) return false;
    const command = commandFor(e, store.get(), isMac);
    if (command) perform(command.id, undefined, host);
    else if (typed(e)) perform("jump", e.key, host);
    return command !== undefined || typed(e);
  };
  document.addEventListener("click", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const act = target?.closest("[data-act]");
    const row = target?.closest(".fm-row");
    const id = row instanceof HTMLElement ? row.dataset.id : undefined;
    if (act instanceof HTMLElement)
      return perform(act.dataset.act ?? "", act.dataset.arg ?? act.dataset.id ?? id, host);
    // Shift reaches from the anchor, Cmd or Ctrl joins the pick, else the row is the one selected.
    if (id && !target?.closest("input"))
      perform(e.shiftKey ? "range" : e.metaKey || e.ctrlKey ? "toggle" : "row", id, host);
  });
  document.addEventListener("dblclick", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const row = target?.closest(".fm-row");
    const s = store.get();
    if (!(row instanceof HTMLElement) || s.layout === "phone" || target?.closest("button, input, .fm-pic")) return;
    // A chooser is always picking: there a folder alone opens.
    if (!picking(s) || (s.chooser && s.tree?.byId.get(row.dataset.id ?? "")?.isFolder))
      perform("open", row.dataset.id, host);
  });
  document.addEventListener("keydown", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (e.defaultPrevented || target?.closest(TYPING)) return;
    // A button or link in focus is what Enter and Space press.
    if ((e.key === "Enter" || e.key === " ") && target?.closest("button, a")) return;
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
