// Apart from feed.js: the page's first load needs this and none of that.
/** How far adds are together, by their bytes; null for none. @param {readonly {size: number, fraction: number | null}[]} adds @returns {number | null} */
export function shareOf(adds) {
  const total = adds.reduce((n, a) => n + a.size, 0);
  return total ? adds.reduce((n, a) => n + a.size * Math.min(1, a.fraction ?? 0), 0) / total : null;
}
