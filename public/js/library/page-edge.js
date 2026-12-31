// The handle at the right of a page that stands beside its thumbnails and leaves the window room there: dragged out the page is
// as wide as that, higher than its room and scrolled down; dragged back, or pressed twice, it is whole again. Not kept: another
// item starts whole.
import { V } from "../core/copy-library-pane.js";
import { follow } from "../core/follow.js";
import { el } from "../core/ui.js";

/** An arrow key's step, px. */
const STEP = 48;
/** Under this much the page gains too little for a handle, and a drag back to it is a page whole again, px. */
const LEAST = 32;

/** @param {HTMLElement} frame @param {HTMLElement} page @param {() => void} sized */
export function createPageEdge(frame, page, sized) {
  const node = el("span", {
    class: "fm-page-edge grip",
    role: "separator",
    tabindex: "0",
    "aria-orientation": "vertical",
    "aria-label": V.resizePage,
    hidden: "",
  });
  /** The width asked for, none for a page seen whole. @type {number | null} */
  let asked = null;
  let whole = 0;
  /** @param {number | null} to */
  const ask = (to) => {
    asked = to && to > whole + LEAST ? to : null;
    sized();
  };
  node.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    e.preventDefault();
    const from = page.offsetWidth - e.clientX;
    follow(e, 0, (m) => ask(from + m.clientX), undefined, node);
  });
  node.addEventListener("dblclick", () => ask(null));
  node.addEventListener("keydown", (e) => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    // Not a turn of the page.
    e.preventDefault();
    e.stopPropagation();
    ask(page.offsetWidth + d * STEP);
  });
  const off = () => {
    node.hidden = true;
    frame.removeAttribute("data-wide");
  };
  return {
    node,
    off,
    reset() {
      asked = null;
    },
    /** @param {number} least the page's width when it is whole @param {number} most what there is for it */
    fit(least, most) {
      whole = least;
      if (most - least < LEAST) return off();
      const wide = asked ? Math.min(asked, most) : least;
      node.hidden = false;
      frame.toggleAttribute("data-wide", !!asked);
      frame.style.setProperty("--page-wide", `${wide}px`);
    },
  };
}
