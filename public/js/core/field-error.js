// What is wrong with a form's field, for the pages that have one (not in ui.js, which loads on every page): the toast says
// it, heard at once, and the field is marked while the focus stays where the page put it.

/** The toast is no part of a first load; it is asked for once the page is idle, so its live region stands before its first words. */
const part = new Promise((idle) => (globalThis.requestIdleCallback ?? setTimeout)(idle)).then(
  () => import("./toast.js"),
);
part.catch(() => {});

/** A title of two to four words, or that and a line. @typedef {string | [string, string]} Words */

/**
 * The toast and the field's `aria-invalid` follow the same words; "" clears both. A form with several fields names the one
 * at fault with `at`. A page of one card keeps it clear of the toast itself (core/toast-place.js).
 * @param {HTMLElement} field
 * @returns {(words: Words, at?: HTMLElement) => void}
 */
export const fieldError = (field) => {
  let marked = field;
  /** @type {import("./toast.js").Toast | null} */
  let said = null;
  return (words, at = field) => {
    marked.removeAttribute("aria-invalid");
    marked = at;
    if (words !== "") at.setAttribute("aria-invalid", "true");
    const old = said;
    const [title, body = ""] = [words].flat();
    if (old && old.title === title) return;
    // Gone by its own time or a tap, the same words may come again.
    const left = () => {
      if (said === now) said = null;
    };
    const now = title ? { title, body, tone: /** @type {const} */ ("error"), left } : null;
    said = now;
    part
      .then(({ toast, untoast }) => {
        if (old) untoast(old);
        if (now && said === now) toast(now);
      })
      .catch(() => {});
  };
};
