// How large a text file's letters are, by a step from the size it opens at: smaller, back to that, larger, in a bar of their own, as a film's sound
// and pause are (large-bar.js `apart`), in the Library and in a session, where the big screen follows. css/text-page.css sizes
// all of a text by its letters; whoever shows one multiplies them by --zoom.
import { ICONS } from "../core/icons.js";
import { el, icon } from "../core/ui.js";
import { ZOOM } from "../shared/session.js";
import { LIBRARY_ICONS } from "./icons.js";
import { MENU_ICONS } from "./menu-icons.js";

/** @param {number} n the step, 0 as it opens @returns {string} the value of --zoom */
export const zoomOf = (n) => String(Math.round(ZOOM.by ** n * 1000) / 1000);

/** The three buttons. @param {(n: number) => void} pressed told the step it asks for */
export function sizeButtons(pressed) {
  let now = 0;
  /** @param {() => number} to @param {string} label @param {import("../types.js").IconPart[]} glyph */
  const make = (to, label, glyph) => {
    const b = el("button", { class: "btn secondary", type: "button", "aria-label": label, title: label }, [
      icon(glyph),
    ]);
    b.addEventListener("click", () => {
      const n = to();
      if (n !== now && n >= ZOOM.min && n <= ZOOM.max) pressed(n);
    });
    return b;
  };
  const less = make(() => now - 1, "Smaller Text", LIBRARY_ICONS.minus);
  const more = make(() => now + 1, "Larger Text", ICONS.plus);
  const reset = make(() => 0, "Reset Text Size", MENU_ICONS["rotate-ccw"]);
  return {
    nodes: [less, reset, more],
    /** @param {number} n the step that is on show */
    show(n) {
      now = n;
      // Not `disabled`: focus stays on the one just pressed.
      less.setAttribute("aria-disabled", String(n <= ZOOM.min));
      reset.setAttribute("aria-disabled", String(n === 0));
      more.setAttribute("aria-disabled", String(n >= ZOOM.max));
    },
  };
}
