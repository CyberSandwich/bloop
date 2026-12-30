// A form field's error line, for the pages that have one (not in ui.js, which loads on every page).
import { ariaFlag, setText } from "./ui.js";

/**
 * The text, the line's `is-on` and the field's `aria-invalid` all follow one string; "" clears. The text's element sits
 * directly in the line. A form with several fields names the one at fault with `at`.
 * @param {HTMLElement} field @param {HTMLElement} textEl
 * @returns {(text: string, at?: HTMLElement) => void}
 */
export const fieldError = (field, textEl) => {
  const line = /** @type {HTMLElement} */ (textEl.parentElement);
  let marked = field;
  return (text, at = field) => {
    setText(textEl, text);
    line.classList.toggle("is-on", text !== "");
    ariaFlag(marked, "aria-invalid", false);
    marked = at;
    ariaFlag(at, "aria-invalid", text !== "");
  };
};
