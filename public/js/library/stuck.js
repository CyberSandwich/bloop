// The list header's cover (library-chrome.css `.is-stuck`) and a short list's hold (`.is-short`): classes on #files, set on
// scroll and after each draw. The cover is drawn by CSS from the class alone, so a frame of scroll before it lands shows
// nothing wrong, and the whole thing loads after first paint (nothing scrolls before it).
/** @import {createStore} from "./state.js" */
import { byId } from "../core/ui.js";
import { REPAINTS } from "./state.js";

/** @param {ReturnType<typeof createStore>} state */
export function mountStuck(state) {
  const [files, app] = [byId("files"), byId("app")];
  function mark() {
    // The page scrolls, or the box the list stands in over a session (choose.css).
    const box = document.getElementById("over")?.getBoundingClientRect();
    const [edge, room] = box?.height ? [box.top, box.height] : [0, innerHeight];
    // The phone draws no header.
    const head = state.get().layout === "phone" ? null : files.querySelector(".fm-head");
    const at = head ? Number.parseFloat(getComputedStyle(head).top) : 0;
    // A list that fits the window holds still as a whole when the page scrolls for a taller sidebar, so its rows never
    // slide under its own header. The dock's room, the list's margin, counts: held still, its last row stays under the bar.
    const foot = Number.parseFloat(getComputedStyle(files).marginBottom);
    const short = !!head && files.offsetHeight <= room - 2 * at - foot;
    files.classList.toggle("is-short", short);
    const under = !!head && head.getBoundingClientRect().top - edge <= at + 0.5;
    files.classList.toggle("is-stuck", !short && under && scrollY + app.scrollTop > 0);
  }
  addEventListener("scroll", mark, { capture: true, passive: true });
  state.on([...REPAINTS, "layout"], mark);
  mark();
}
