// What the pointer's gestures decide, apart from the page: a press's gesture, the sizes a resize allows, the rows a
// marquee covers, the column a drag lands in, where a dragged row may drop and how an ordered list takes a move. Pure, so
// a test reaches each rule; pointer.js and dnd.js do the drawing.

/** The sidebar is hidden dragged under this wide, and no wider than the max; the pane closes under its own collapse. */
export const SIDE_COLLAPSE = 140;
export const SIDE_MAX = 280;
const PANE_COLLAPSE = 140;
const RAIL_MIN = 120;
const RAIL_COLLAPSE = 70;
const RAIL_MAX = 640;

/**
 * The gesture a press on `target` starts, or null. `phone`: the layout is the phone's; `trash`: the view is Trash.
 * @param {Element} target @param {{phone: boolean, trash: boolean}} on
 * @returns {"rail" | "side" | "pane" | "head" | "press" | "band" | null}
 */
export function gestureOf(target, { phone, trash }) {
  if (target.closest(".fm-rail-edge")) return "rail";
  if (target.closest(".fm-edge")) return "side";
  if (target.closest("#divide")) return "pane";
  if (target.closest(".fm-head .fm-cols > [data-c]")) return phone || trash ? null : "head";
  if (!target.closest("#files")) return null;
  if (target.closest(".fm-row")) return phone && !target.closest("button") ? "press" : null;
  return phone || target.closest(".fm-head, button, input") ? null : "band";
}

/** The sidebar a drag to `x` leaves: hidden under the collapse, else this wide. @param {number} x */
export const sideSize = (x) => ({ hidden: x < SIDE_COLLAPSE, width: Math.min(x, SIDE_MAX) });

/** The large view's rail a drag to `x` leaves: 0, shut, under the collapse. @param {number} x */
export const railSize = (x) => (x < RAIL_COLLAPSE ? 0 : Math.max(RAIL_MIN, Math.min(x, RAIL_MAX)));

/** The pane a drag to `x` leaves: closed under the collapse, else this wide, never under `min`. @param {number} x @param {number} min */
export const paneSize = (x, min) => ({ off: x < PANE_COLLAPSE, width: Math.max(min, x) });

/**
 * The ids whose rects the band `[x1, y1, x2, y2]` touches, every rect read before the page scrolled by `[dx, dy]`.
 * @param {{id: string, rect: {left: number, right: number, top: number, bottom: number}}[]} rows
 * @param {[number, number, number, number]} band @param {[number, number]} [scrolled]
 */
export function covered(rows, [x1, y1, x2, y2], [dx, dy] = [0, 0]) {
  return rows
    .filter(({ rect: r }) => r.bottom - dy > y1 && r.top - dy < y2 && r.right - dx > x1 && r.left - dx < x2)
    .map((r) => r.id);
}

/**
 * The place a dragged column takes among the shown ones: it passes a neighbour once its leading edge is past that one's
 * middle, so a column wider than its neighbour still can; the gap between is the hysteresis.
 * @param {{left: number, width: number}[]} places the shown columns at rest, in order @param {number} from the dragged one's index @param {number} left where its left edge is now
 */
export function columnAt(places, from, left) {
  const w = places[from]?.width ?? 0;
  const mid = (/** @type {number} */ i) => (places[i]?.left ?? 0) + (places[i]?.width ?? 0) / 2;
  const passed = (/** @type {number} */ i) => (i > from ? left + w > mid(i) : left < mid(i));
  return (
    from + places.filter((_, i) => i > from && passed(i)).length - places.filter((_, i) => i < from && passed(i)).length
  );
}

/** Whether `folder` is `ancestor` or inside it. @param {ReadonlyMap<string, {parent: string | null}>} byId @param {string} folder @param {string} ancestor */
function within(byId, folder, ancestor) {
  for (let at = /** @type {string | null} */ (folder), hops = 0; at && hops <= byId.size; hops++) {
    if (at === ancestor) return true;
    at = byId.get(at)?.parent ?? null;
  }
  return false;
}

/** Whether `ids` may drop on `to`: a folder or the top, never one of them or inside one of them. @param {ReadonlyMap<string, {parent: string | null}>} byId @param {readonly string[]} ids @param {string} to */
export const dropsOn = (byId, ids, to) => !ids.some((id) => within(byId, to, id));

/** `ids` moved to index `at` of `shown`, or null when that changes nothing. @param {readonly string[]} shown @param {readonly string[]} ids @param {number} at */
export function reorder(shown, ids, at) {
  const rest = shown.filter((p) => !ids.includes(p));
  rest.splice(at - shown.slice(0, at).filter((p) => ids.includes(p)).length, 0, ...ids);
  return rest.join() === shown.join() ? null : rest;
}

/** The scroll speed, px a frame, of a drag at `y`: faster the nearer the edge of `[top, bottom]`, within `band` of it. @param {number} y @param {number} top @param {number} bottom @param {number} band @param {number} max */
export function edgeSpeed(y, top, bottom, band, max) {
  const [up, down] = [top + band - y, y - (bottom - band)];
  return up > 0 ? -max * Math.min(1, up / band) : down > 0 ? max * Math.min(1, down / band) : 0;
}

/**
 * The argument of `row-press`, a long press on a row (pointer.js runs it, the page's region registers what it does): where
 * it was held, then the row's id, last since an id may hold any character.
 * @param {string} id @param {{x: number, y: number}} at
 */
export const pressArg = (id, at) => `${at.x},${at.y},${id}`;

/** The row and the point a `row-press` argument names. @param {string} arg */
export function pressOf(arg) {
  const [x = "", y = ""] = arg.split(",", 2);
  return { id: arg.slice(x.length + y.length + 2), at: { x: Number(x), y: Number(y) } };
}
