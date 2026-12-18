// A form field's error line, for the pages that have one (not in ui.js, which loads on every page).
import { ariaFlag, setText } from "./ui.js";

/**
 * The text, the line's `is-on` and the field's `aria-invalid` all follow one string; "" clears. The text's element sits
 * directly in the line.
 * @param {HTMLElement} field @param {HTMLElement} textEl
 * @returns {(text: string) => void}
 */
export const fieldError = (field, textEl) => {
  const line = /** @type {HTMLElement} */ (textEl.parentElement);
  return (text) => {
    setText(textEl, text);
    line.classList.toggle("is-on", text !== "");
    ariaFlag(field, "aria-invalid", text !== "");
  };
};
