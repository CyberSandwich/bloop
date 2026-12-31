// The mark on a page of cards, for each page that has it: afloat in its host (css/mark.css beside the cards, css/mark-over.css
// over them) after first paint. Where it does not load, or this browser cannot run it, its host is left empty and the sheet
// stands the same mark there, still.
import { byId } from "./dom.js";
import { styled } from "./sheet.js";

/** @typedef {ReturnType<typeof import("./mascot.js").mount>} Mark */

/**
 * Whether the page this tab showed last had the mark too, or was this one: it is there already, so it does not come in
 * again. Kept on the tab's own history entry, nowhere else; a browser that cannot say reads as no.
 */
function wasHere() {
  const nav = globalThis.navigation;
  const had = (/** @type {NavigationHistoryEntry | null | undefined} */ entry) =>
    Boolean(/** @type {{mark?: boolean} | undefined} */ (entry?.getState())?.mark);
  // An address changed in place (history.replaceState) comes without it, so it is written again.
  const note = () => {
    const now = nav?.currentEntry;
    if (now && !had(now))
      nav.updateCurrentEntry({ state: { .../** @type {object | undefined} */ (now.getState()), mark: true } });
  };
  try {
    if (!nav?.currentEntry) return false;
    const came = nav.activation;
    // Come back to from a page without it, this one's own note is an old one.
    const here = had(came && came.navigationType !== "reload" ? came.from : nav.currentEntry);
    note();
    nav.addEventListener("currententrychange", note);
    return here;
  } catch {
    return false;
  }
}

/** A page of one column: the mark keeps off it, and nothing there changes. */
const column = { things: () => [{ el: byId("main") }], changing: () => false };

/**
 * @param {HTMLElement} host @param {Parameters<typeof import("./mascot.js").mount>[1]} [around] what it keeps off
 * @returns {Promise<Mark | null>}
 */
export async function floatMark(host, around = column) {
  try {
    // A module can run, and its imports come from the cache, before anything is painted.
    await new Promise((painted) => requestAnimationFrame(() => setTimeout(painted)));
    const laid = styled("/css/mark-over.css");
    const [{ mount }] = await Promise.all([import("./mascot.js"), styled("/css/mascot.css"), laid]);
    const mark = mount(host, around);
    mark.enter(wasHere());
    return mark;
  } catch {
    return null;
  } finally {
    host.classList.add("has-tried");
  }
}
