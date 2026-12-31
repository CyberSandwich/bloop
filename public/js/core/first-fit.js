// The first arrangement that fits. A page lists its ways of standing, best first, as words for its sheet (`[data-fit~="row"]`);
// this sets each on the box and keeps the first that `fits` says yes to, the last where none does. It always starts from the
// best, so what stands depends on the room alone, never on what stood there before, and it cannot flip between two.

/**
 * @param {HTMLElement} box @param {string[]} ways best first @param {() => boolean} fits read from the page as it now stands
 * @returns {string} the way that stands
 */
export function firstFit(box, ways, fits) {
  let stands = "";
  for (const way of ways) {
    stands = box.dataset.fit = way;
    if (fits()) break;
  }
  return stands;
}

/**
 * Whether no part comes within `gap` px of a corner.
 * @param {DOMRect[]} parts @param {Iterable<Element>} corners @param {number} gap
 */
export const clearOf = (parts, corners, gap) =>
  ![...corners].some((it) => {
    const b = it.getBoundingClientRect();
    return parts.some(
      (a) => a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap,
    );
  });

/** How near a card may come to Back and Help, px. */
const CLEAR = 7;

/**
 * Whether all the page's cards stand in the window, clear of the bar's buttons, with nothing to scroll.
 * @param {HTMLElement[]} corners
 */
export function standsClear(corners) {
  const page = document.documentElement;
  if (page.scrollHeight > page.clientHeight) return false;
  const cards = [...document.querySelectorAll(".plate")].map((it) => it.getBoundingClientRect()).filter((r) => r.width);
  return clearOf(cards, corners, CLEAR);
}
