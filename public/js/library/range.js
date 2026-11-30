// A Shift-click's selection, apart from the DOM so a unit test reaches it (model.js pulls in the page's icons).

/**
 * Every id from the anchor to `to` in list order, both ends included; with no anchor in the list, just `to`.
 * @param {string[]} ids @param {string | null} anchor @param {string} to
 */
export function range(ids, anchor, to) {
  const [a, b] = [ids.indexOf(anchor ?? to), ids.indexOf(to)];
  return a < 0 ? [to] : ids.slice(Math.min(a, b), Math.max(a, b) + 1);
}
