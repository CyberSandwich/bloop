// The list's rows as they are drawn (list.js), for what moves, focuses or marks one of them.

/** The drawn row of an id, if any. @param {string} id @returns {HTMLElement | null} */
export const rowOf = (id) => document.querySelector(`#list .fm-row[data-id="${CSS.escape(id)}"]`);

/** Every drawn row by its id: for many at once, where `rowOf` would search the page for each. @returns {Map<string | undefined, HTMLElement>} */
export const drawnRows = () =>
  new Map(
    [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll("#list .fm-row"))].map((r) => [
      r.dataset.id,
      r,
    ]),
  );

/** Whether a rect stands in the window: only what is seen there moves, however long the list. @param {DOMRect} r */
export const inView = (r) => r.bottom > 0 && r.top < innerHeight;
