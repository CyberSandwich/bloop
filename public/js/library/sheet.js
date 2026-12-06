// /library's sheets, for the lazy modules. Kept out of what intake.js imports: core/modal.js listens on the window at
// import, and intake.js is unit-tested without one.
import { styled } from "../core/lazy.js";
import { openModal } from "../core/modal.js";
import { el, focusTitle, lostFocus } from "../core/ui.js";
import { byKey, glyph } from "./row-view.js";
import { els } from "./state.js";

/**
 * A modal sheet (a `<dialog>`): Escape, Close and the backdrop close it, and focus returns to its opener (plan 7.3).
 * @param {string} labelledBy @param {(Node)[]} parts @param {HTMLElement | null} opener @param {string} [cls]
 */
export async function sheet(labelledBy, parts, opener, cls = "") {
  await styled("/css/library-sheets.css");
  const dialog = /** @type {HTMLDialogElement} */ (
    el("dialog", { class: `sheet lib-sheet glass ${cls}`.trim(), "aria-labelledby": labelledBy }, parts)
  );
  // A repaint while the sheet is open replaces a row's opener; its data-key finds the one drawn in its place.
  const key = opener?.getAttribute("data-key");
  openModal(dialog, {
    opener: () => (opener?.isConnected ? opener : byKey(key)),
    lost: () => lostFocus() && focusTitle(els.title),
  });
  const title = /** @type {HTMLElement | null} */ (dialog.querySelector("[tabindex='-1']"));
  if (title) focusTitle(title);
  return dialog;
}

/** A sheet's Close: the quiet x. */
export const closer = () =>
  el("button", { class: "lib-x", type: "button", "aria-label": "Close", "data-close": "" }, [glyph("x")]);
