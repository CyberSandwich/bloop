// The list header's cover (files-chrome.css `.is-stuck`) and a short list's hold (`.is-short`): classes on #files, set on
// scroll and after each draw. The cover is drawn by CSS from the class alone, so a frame of scroll before it lands shows
// nothing wrong, and the whole thing loads after first paint (nothing scrolls before it).
/** @import {createStore} from "./files-state.js" */
import { byId } from "../core/ui.js";

/** @param {ReturnType<typeof createStore>} state */
export function mountStuck(state) {
  const files = byId("files");
  function mark() {
    // The phone draws no header.
    const head = state.get().layout === "phone" ? null : files.querySelector(".fm-head");
    const at = head ? Number.parseFloat(getComputedStyle(head).top) : 0;
    // A list that fits the window holds still as a whole when the page scrolls for a taller sidebar, so its rows never
    // slide under its own header.
    const short = !!head && files.offsetHeight <= innerHeight - 2 * at;
    files.classList.toggle("is-short", short);
    files.classList.toggle("is-stuck", !!head && !short && head.getBoundingClientRect().top <= at + 0.5 && scrollY > 0);
  }
  addEventListener("scroll", mark, { passive: true });
  state.on(
    ["tree", "loading", "error", "view", "folder", "group", "found", "sort", "trashSort", "cols", "open", "layout"],
    mark,
  );
  mark();
}
