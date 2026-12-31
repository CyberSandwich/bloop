// The handles of a session's page (core/remote-ui.js): one between the slide and its notes, whichever side those stand on, and
// the thumbnails' own edge. Dragged, or moved by the arrow keys; pressed twice, the size is the page's own again, as at each load:
// none is kept (library/sizes.js). The stylesheets keep it within what the window allows.
import { railDrag, setWidth } from "../library/sizes.js";
import { follow } from "./follow.js";
import { el } from "./ui.js";

/** An arrow key's step, px. */
const STEP = 24;
/** Notes dragged narrower than this fold away, and so do those under the slide once the handle is pulled as far past it, px. */
const FOLDS = 90;
/** A press that went no further than this is a tap, px. */
const TAP = 4;

/** Follows a press on a handle until it is let go. @param {PointerEvent} e @param {HTMLElement} edge @param {(m: PointerEvent) => void} move */
function pull(e, edge, move) {
  if (e.button) return;
  e.preventDefault();
  follow(e, 0, move, undefined, edge);
}

/**
 * @param {HTMLElement} frame the large view @param {HTMLElement} stage what holds the slide @param {() => void} sized a size was
 *   asked for: the notes may keep theirs and only the thumbnails move
 * @param {(on: boolean) => void} fold takes the notes away or brings them back; the handle stays (frame data-fold)
 * @returns {{edge: HTMLElement, turned: () => void}} the notes' handle, for the page to place by them, and `turned` for when
 *   they changed sides
 */
export function mountSplit(frame, stage, sized, fold) {
  const edge = el("span", { class: "notes-edge grip", role: "separator", tabindex: "0", "aria-label": "Resize Notes" });
  const under = () => (frame.dataset.fold ?? frame.dataset.notes) === "under";
  const folded = () => !!frame.dataset.fold;
  const which = () => (under() ? "page" : "notes");
  /** @param {"rail" | "notes" | "page"} part @param {number | null} px */
  const ask = (part, px) => {
    setWidth(part, px);
    // What the slide leaves free the two share: notes made narrower widen thumbnails that were set, not a gap.
    const set = Number.parseFloat(document.documentElement.style.getPropertyValue("--rail-w"));
    if (part === "notes" && px && set && frame.dataset.rail === "left") {
      const inset = Number.parseFloat(getComputedStyle(frame).getPropertyValue("--inset"));
      const top = /** @type {HTMLElement} */ (frame.querySelector(".fm-large-top")).offsetHeight;
      const ratio = Number(frame.style.getPropertyValue("--page-ar")) || 16 / 9;
      const free = innerWidth - 2 * inset - (frame.offsetHeight - top - inset) * ratio - px;
      if (free > set) setWidth("rail", Math.round(free));
    }
    sized();
  };
  /** The size asked for, which the notes stay wider than where the slide leaves them more. @param {number} d which way it goes on */
  const from = (d) => {
    const asked = Number.parseFloat(document.documentElement.style.getPropertyValue("--notes-set")) || now();
    return under() ? now() : d > 0 ? Math.max(asked, now()) : Math.min(asked, now());
  };
  /** The size now: the notes' width, or the height the slide has over them. */
  const now = () => (under() ? stage.offsetHeight : innerWidth - frame.getBoundingClientRect().right);
  edge.addEventListener("pointerdown", (e) => {
    const [size, at, was] = [now(), under() ? e.clientY : e.clientX, folded()];
    // Folded away they keep the size they had before this drag, for the tap that brings them back.
    const prior = Number.parseFloat(document.documentElement.style.getPropertyValue(`--${which()}-set`)) || null;
    const away = () => {
      setWidth(which(), prior);
      fold(true);
    };
    // Under the slide: how far up brings them back, and whether the pointer has been near the slide since, from where it folds them.
    let back = at - FOLDS / 2;
    let near = !was;
    pull(e, edge, (m) => {
      if (!under()) {
        const wide = Math.round(size + at - m.clientX);
        if (wide < FOLDS) return folded() ? undefined : away();
        if (folded()) fold(false);
        return ask("notes", wide);
      }
      if (folded()) {
        if (m.clientY > back) return;
        fold(false);
        near = false;
      }
      const { top, bottom } = stage.getBoundingClientRect();
      const far = m.clientY - bottom > FOLDS;
      if (!far) near = true;
      if (far && near) {
        back = m.clientY - TAP;
        return away();
      }
      ask("page", Math.max(1, Math.round(m.clientY - top)));
    });
    // Folded, a tap is enough.
    const tapped = (/** @type {PointerEvent} */ u) => {
      if (was && Math.abs((under() ? u.clientY : u.clientX) - at) <= TAP) fold(false);
    };
    edge.addEventListener("pointerup", tapped, { once: true });
  });
  edge.addEventListener("dblclick", () => {
    if (folded()) fold(false);
    ask(which(), null);
  });
  edge.addEventListener("keydown", (e) => {
    /** @type {Record<string, number>} */
    const more = under() ? { ArrowDown: 1, ArrowUp: -1 } : { ArrowLeft: 1, ArrowRight: -1 };
    const d = more[e.key];
    if (!d) return;
    // Not a turn of the page.
    e.preventDefault();
    e.stopPropagation();
    if (e.key === (under() ? "ArrowUp" : "ArrowLeft") && folded()) return fold(false);
    if (folded()) return;
    const to = from(d) + d * STEP;
    if (!under() && to < FOLDS) return fold(true);
    ask(which(), Math.max(1, to));
  });
  frame.addEventListener("pointerdown", (e) => {
    const rail = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest(".fm-rail-edge"));
    if (!rail) return;
    const to = railDrag(rail, e.clientX);
    pull(e, rail, (m) => {
      to(m.clientX);
      sized();
    });
  });
  frame.addEventListener("dblclick", (e) => {
    if (/** @type {Element} */ (e.target).closest(".fm-rail-edge")) ask("rail", null);
  });
  return { edge, turned: () => edge.setAttribute("aria-orientation", under() ? "horizontal" : "vertical") };
}
