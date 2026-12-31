// Which layout the large view takes, for this window, item and page count: where a paged item's thumbnails stand, whether
// the item has the window's full height, and where the bar goes. Pure: the sizes are measured by large.js, the look of each
// answer is library-large.css's.

/**
 * Whether an item as high as the window still leaves `sides` free at each side of it.
 * @param {{w: number, h: number}} window its height less the frame's inset is the item's @param {number} inset @param {number} ratio the item's width by its height @param {number} sides
 */
export const leavesSides = ({ w, h }, inset, ratio, sides) => (w - (h - 2 * inset) * ratio) / 2 >= sides;

/** As high as this a page has a margin on top that holds the name, px. */
const MARGIN = 920;
/** What the name, the bar and Close need in one row, px. */
const ROW = 600;
/** What the bar's buttons take one over the other, px: alone, under the count, and with the item's own bar over them; of that bar in a column a sign with its gap, and what the ends add. */
const STACKED = { alone: 114, count: 156, two: 182, sign: 54, ends: 6 };
/**
 * The bar with its buttons one over the other at an item's side, by the height there is: the item's own two signs over the rest,
 * or, where that is too high, one over the other too and beside it ("pair"). Null: it is too high either way.
 * @param {number} high @param {{wide: number, sign: number, signs: number, count: boolean}} bar the widest button with its padding, a sign with its, how many the item's own bar has, and whether there is the page count
 * @returns {{wide: number, high: number, pair: boolean} | null}
 */
export function stacked(high, { wide, sign, signs, count }) {
  const one = count ? STACKED.count : STACKED.alone;
  const all = signs ? STACKED.two : one;
  const pair = Math.max(one, signs * STACKED.sign + STACKED.ends);
  if (high >= all) return { wide, high: all, pair: false };
  return signs && high >= pair ? { wide: wide + sign, high: pair, pair: true } : null;
}

/**
 * How wide the column at the left is where an item has the window's full height between the name and Close, the bar under the
 * name: the item first, the name has what it leaves, down to its picture and arrow. Null where the item would not fit there, or would be no larger than under the row (`row`, its width
 * there): then the bar stands in that.
 * @param {number} w the window's width @param {number} item the item's width at that height @param {{name: number, words: number, arrow: number, bar: number, close: number, inset: number, row: number}} parts the name's whole width, the least of it with words, and without
 */
export function columnBetween(w, item, { name, words, arrow, bar, close, inset, row }) {
  const free = w - close - 4 * inset;
  const least = Math.max(words, bar) + item > free ? Math.max(arrow, bar) : Math.max(words, bar);
  if (least + item > free || item <= row) return null;
  return Math.max(least, Math.min(name, free - item));
}
/**
 * Whether the bar stands beside an item under the row that is as large as it gets there: where the row has no room for it and the
 * name's words, and the two fit side by side.
 * @param {{w: number, h: number}} room @param {{w: number, h: number}} box the item at its largest in it @param {{wide: number, inset: number, crowded: boolean}} bar
 */
export const fitsBeside = (room, box, { wide, inset, crowded }) => crowded && box.w + wide + 3 * inset <= room.w;
/**
 * Whether the item stands at the left as high as the window, all else right of it: the row on top, the notes under that. In a
 * low window that is wide enough, where a row over the item would leave it small.
 * @param {{w: number, h: number}} window @param {number} inset @param {number} ratio the item's width by its height @param {number} short under this height a window is low @param {boolean} notes whether it has any: without them the bar has its place at the item's side while it fits there
 */
export const isStrip = ({ w, h }, inset, ratio, short, notes) =>
  h <= short && w - (h - 2 * inset) * ratio - 3 * inset >= ROW && (notes || h - 2 * inset < STACKED.count);

/** Whether pages side by side leave the name, the bar and Close a place of their own, so that they do not cover the page on show. @param {{w: number, h: number}} room @param {number} ratio */
export const holdsAcross = ({ w, h }, ratio) => 1.5 * h * ratio + ROW <= w;

/**
 * Where a paged item's thumbnails stand, on the side that leaves the page larger, and how wide each is. "left": a column
 * beside it, as wide as the page leaves it. Under it they grow with the height the page leaves: "row", one line from left to
 * right, each up to a third of the width, then "grid", once two lines of quarters fit: as large as shows them all, up to
 * half the width; more pages than fit at their least width are scrolled. "across": no thumbnails, as the window is short and
 * wide: the pages themselves, as high as it, side by side. So are tall pages where it holds two: the bar over them has its
 * buttons one over the other ("stacked"), and where the name would lie on their text they stand under the row ("none").
 * @param {{w: number, h: number, full: number}} room the page and its thumbnails share it; the height without the row on top @param {number} ratio the page's width by its height
 * @param {{side: number, strip: number, thumb: number, gap: number, apart: number, short: number}} least the column's width and one line's
 *   height, their gap to the page (apart) included; a thumbnail's width; the space between two and around them; the
 *   height under which a window is short: wide enough for a page and a half, its pages stand side by side
 * @param {number} pages
 * @returns {{at: "left" | "row" | "grid" | "across", columns: number, size: number, over?: "stacked" | "none"}}
 */
export function placeThumbs({ w, h, full }, ratio, { side, strip, thumb, gap, apart, short }, pages) {
  if (full < short && 1.5 * full * ratio <= w) return { at: "across", columns: pages, size: 0 };
  if (ratio < 1 && 2 * h * ratio <= w) {
    const over = full >= MARGIN && 2 * full * ratio <= w;
    return { at: "across", columns: pages, size: 0, over: over ? "stacked" : "none" };
  }
  const beside = Math.min(w - side, h * ratio);
  const over = Math.min(w, (h - strip) * ratio);
  if (beside >= over) return { at: "left", columns: 1, size: 0 };
  const left = h - over / ratio - apart;
  /** A thumbnail's width with `n` to a line, and in `lines` lines. */
  const across = (/** @type {number} */ n) => (w - gap) / n - gap;
  const down = (/** @type {number} */ lines) => ((left - gap) / lines - gap) * ratio;
  if (down(2) < across(4)) return { at: "row", columns: pages, size: Math.min(down(1), across(3)) };
  const most = Math.max(2, Math.floor((w - gap) / (thumb + gap)));
  let best = { columns: most, size: 0 };
  for (let n = 2; n <= most; n++) {
    const size = Math.min(across(n), down(Math.ceil(pages / n)));
    if (size > best.size) best = { columns: n, size };
  }
  return { at: "grid", ...(best.size < thumb ? { columns: most, size: across(most) } : best) };
}

/**
 * The outline of a card whose last line is not full: it ends where that line does, its inner corner as round as the others.
 * @param {{w: number, h: number}} card @param {{x: number, y: number}} end where the last line ends and starts @param {number} r
 */
export const cutCard = ({ w, h }, { x, y }, r) => {
  const turn = (/** @type {number} */ to, /** @type {number} */ at, inward = 0) =>
    `A${r} ${r} 0 0 ${inward ? 0 : 1} ${to} ${at}`;
  return [
    `M${r} 0H${w - r}${turn(w, r)}V${y - r}${turn(w - r, y)}H${x + r}${turn(x, y + r, 1)}`,
    `V${h - r}${turn(x - r, h)}H${r}${turn(0, h - r)}V${r}${turn(r, 0)}Z`,
  ].join("");
};

/**
 * Whether Up and Down turn the open item's pages and so never leave it, past the first or last neither: an item of several,
 * in every layout, and whatever is presented. Else they step to the next file.
 * @param {number} pages @param {boolean} presenting
 */
export const keepsItem = (pages, presenting) => presenting || pages > 1;

/**
 * The page (0-based) that scrolled pages have on show, down or across: read as far down the window as they are scrolled, so
 * the first counts at the start and the last at the end. A bounce past either end is that end.
 * @param {number} scrolled @param {number} all their whole length @param {number} seen the window's part of it
 * @param {{start: number, pitch: number, gap: number, pages: number}} rows where the first starts, how far it is from one to the next, and
 *   between two; past the last there may be the floating bar's room
 */
export function pageAt(scrolled, all, seen, { start, pitch, gap, pages }) {
  const range = Math.max(all - seen, 0);
  const from = Math.min(Math.max(scrolled, 0), range);
  const y = from + seen * (from / Math.max(range, 1));
  return Math.min(Math.max(Math.ceil((y - start + gap) / pitch) - 1, 0), pages - 1);
}

/**
 * Where the bar stands, by the room the item leaves: "side", from its foot up, of one that has the full height or is tall
 * with room beside it; else "under" it where the row's height is free; else null, the row on top. With thumbnails under the
 * item or pages side by side the bar never leaves its own place.
 * @param {{rail: string | undefined, full: boolean, box: {w: number, h: number}, right: number, foot: number}} item its
 *   box, and what is free right of and under it
 * @param {{wide: number, inset: number, row: number}} bar the widest button with its padding, the frame's inset, the top row's height
 * @returns {"side" | "under" | null}
 */
export function barPlace({ rail, full, box, right, foot }, { wide, inset, row }) {
  if (rail && rail !== "left") return null;
  if (full || (box.h >= box.w && right >= wide + 2 * inset)) return "side";
  return foot >= row ? "under" : null;
}
