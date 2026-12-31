// The one modal dialog (WAI-ARIA APG, Dialog (Modal)): a native `<dialog>` the caller labels (aria-labelledby its h2, or
// aria-label), opened with showModal(). It closes on Escape, on a tap outside its box (unless `light` is off) and on
// any [data-close], and returns focus to what opened it. A toast showing is lifted into or out of it, so no caller does.
// Its sheet is sheet.css's `.sheet` holding one `.sheet-card` and a `.sheet-foot` bar; the one close button is `closeButton`.
import { ICONS } from "./icons.js";
import { styled } from "./sheet.js";
import { liftToast } from "./toast.js";
import { el, icon, linger } from "./ui.js";

await styled("/css/sheet.css");

/**
 * The sheet's one close button: a round X that closes the dialog holding it.
 * @param {string} label its accessible name @param {Record<string, string>} [attrs]
 */
export const closeButton = (label, attrs = {}) =>
  el("button", { class: "close", type: "button", "aria-label": label, "data-close": "", ...attrs }, [icon(ICONS.x)]);

/** The control last pressed: Safari does not focus a button on a click, so a tap's opener is not the active element. @type {Element | null} */
let tapped = null;
addEventListener(
  "pointerdown",
  (e) => (tapped = /** @type {Element} */ (e.target).closest("button, a, [tabindex]")),
  true,
);

/**
 * Wires the dialog once and returns the function that opens it (a no-op while it is open).
 * @param {HTMLDialogElement} dialog
 * @param {object} [o]
 * @param {boolean} [o.keep] stays in the page when closed, for a dialog opened again
 * @param {boolean} [o.light] a tap outside closes it; off for a question that must be answered
 * @param {() => HTMLElement | null} [o.opener] the element to focus on close, when the one open now may be replaced
 * @param {() => void} [o.lost] runs when nothing is left to focus
 */
export function bindModal(dialog, { keep = false, light = true, opener, lost } = {}) {
  /** @type {Element | null} */
  let from = null;
  dialog.addEventListener("click", (e) => {
    const box = dialog.getBoundingClientRect();
    const outside = e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom;
    if ((light && e.target === dialog && outside) || /** @type {Element} */ (e.target).closest("[data-close]"))
      dialog.close();
  });
  dialog.addEventListener("close", () => {
    liftToast();
    if (!keep) linger(dialog, () => dialog.remove());
    const back = opener ? opener() : from;
    if (back?.isConnected) /** @type {HTMLElement} */ (back).focus();
    else lost?.();
  });
  return () => {
    if (dialog.open) return;
    from = document.activeElement === document.body ? tapped : document.activeElement;
    if (!dialog.isConnected) document.body.append(dialog);
    dialog.showModal();
    liftToast();
  };
}

/** Opens a dialog built for this once; it leaves the page when closed. @param {HTMLDialogElement} dialog @param {Parameters<typeof bindModal>[1]} [o] */
export const openModal = (dialog, o) => bindModal(dialog, o)();
