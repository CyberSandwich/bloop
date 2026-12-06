// /library's sheets, for the lazy modules. Kept out of what intake.js imports: core/modal.js listens on the window at
// import, and intake.js is unit-tested without one.
import { styled } from "../core/lazy.js";
import { closeButton, openModal } from "../core/modal.js";
import { el, focusTitle, lostFocus } from "../core/ui.js";
import { byKey } from "./row-view.js";
import { els } from "./state.js";

/**
 * A modal sheet (a `<dialog>` that is itself the bubble): Escape, Close and the backdrop close it, and focus returns to
 * its opener (plan 7.3).
 * @param {string} labelledBy @param {(Node)[]} parts @param {HTMLElement | null} opener @param {string} [cls]
 */
export async function sheet(labelledBy, parts, opener, cls = "") {
  await styled("/css/library-sheets.css");
  const dialog = /** @type {HTMLDialogElement} */ (
    el("dialog", { class: `sheet sheet-bubble glass glass-pane ${cls}`.trim(), "aria-labelledby": labelledBy }, parts)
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

/** A sheet's head: its title and Close. @param {HTMLElement} title */
export const head = (title) => el("div", { class: "lib-sheet-head" }, [title, closeButton("Close")]);
