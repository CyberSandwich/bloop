// The pure parts of menu.js: where a menu sits in the room it is given, and which item a key moves to (WAI-ARIA APG, Menu).

const GAP = 4;
const EDGE = 8;

/**
 * Where a menu of `size` opens beside `anchor`, inside `slot`: under the opener from its start edge when that fits, else
 * ending at the opener's end edge, else above it; never out of the slot, so a menu taller than the room scrolls.
 * All boxes are in the slot's own coordinates.
 * @param {{left: number, right: number, top: number, bottom: number}} anchor
 * @param {{w: number, h: number}} size @param {{w: number, h: number}} slot
 * @returns {{left: number, top: number, maxHeight: number}}
 */
export function place(anchor, size, slot) {
  const maxHeight = Math.max(0, slot.h - 2 * EDGE);
  const h = Math.min(size.h, maxHeight);
  const below = anchor.bottom + GAP;
  const above = anchor.top - GAP - h;
  const top = below + h <= slot.h - EDGE ? below : above >= EDGE ? above : slot.h - EDGE - h;
  const start = anchor.left + size.w <= slot.w - EDGE ? anchor.left : anchor.right - size.w;
  const left = Math.max(EDGE, Math.min(start, slot.w - EDGE - size.w));
  return { left, top, maxHeight };
}

/**
 * Where a menu of `size` opens at a point (a pointer's, a press's): its corner on the point, kept EDGE inside the slot;
 * `up` ends it above the point instead.
 * @param {{x: number, y: number, up?: boolean}} point
 * @param {{w: number, h: number}} size @param {{w: number, h: number}} slot
 * @returns {{left: number, top: number, maxHeight: number}}
 */
export function placeAtPoint({ x, y, up = false }, size, slot) {
  const clamp = (/** @type {number} */ v, /** @type {number} */ room) => Math.max(EDGE, Math.min(v, room - EDGE));
  return {
    left: clamp(x, slot.w - size.w),
    top: up ? y - size.h - 2 * GAP : clamp(y, slot.h - size.h),
    maxHeight: Math.max(0, slot.h - 2 * EDGE),
  };
}

/**
 * The index a key moves to from `at` among `count` items (arrows wrap, Home and End jump), or null for any other key.
 * @param {string} key @param {number} at @param {number} count
 */
export function step(key, at, count) {
  if (key === "ArrowDown") return (at + 1) % count;
  if (key === "ArrowUp") return (at - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/**
 * The next item after `at` whose label starts with the typed character, wrapping; -1 when none does.
 * @param {string} char @param {number} at @param {readonly string[]} labels
 */
export function typeahead(char, at, labels) {
  const c = char.toLowerCase();
  for (let n = 1; n <= labels.length; n++) {
    const i = (at + n) % labels.length;
    if (labels[i]?.toLowerCase().startsWith(c)) return i;
  }
  return -1;
}
