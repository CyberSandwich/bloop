// How the two ways in stand in a room: the code to scan and the card to type it, each with its head. Arithmetic on parts
// measured once (screen-qr.js), so a window dragged through every size costs one look at the page. Pure.
import { qrSize } from "./qr.js";

/** @typedef {{w: number, h: number}} Size */
/**
 * What stands in the room, each size a share of its type's (em): the two heads, and the typed card in each of its shapes.
 * @typedef {{scan: Size, type: Size, steps: Record<string, Size>}} Parts
 */
/**
 * The room in px: the page's box, how far its safe edges lie in, the lowest edge of the bar's buttons, and how far those reach
 * in from the left and from the right.
 * @typedef {{w: number, h: number, top: number, right: number, bottom: number, left: number, bar: number, back: number, here: number}} Room
 */
/** @typedef {{fit: string, qr: number, type: number, apart: number, gap: number, line: number, pad: number[]}} Fit */

/** The code: 5 px a module at least (about 5.4 cm: a camera reads it from arm's length); 3 where the window is held or stood
 * close. */
const FLOOR = 205;
const SMALL = 123;
/** At most this share of the height, a low window's up to LOW px; stacked, HIGH of the width. Without
 * heads PHONE of it up to PHONE_MOST px, then TABLET of it: more would drop the heads for a code that is large enough. */
const SHARE = 0.6;
const LOW = 288;
const HIGH = 0.82;
const PHONE = 0.7;
const PHONE_MOST = 308;
const TABLET = 0.58;
/** The largest, which grows with the longer side past 2560 px: a 4K screen at 100% is read from as far. */
const MOST = 720;
const WIDE = MOST / 2560;
/** How far the cards stay from the bar's buttons, and the heads' row from the bar. */
const CLEAR = 8;
const UNDER = 16;
const AIR = 24;

/**
 * Every way to stand and what it is worth: heads over their cards, `left` of them, in a `column`, or `none`; the typed card's
 * buttons `tall` (glyph over the words), `flat` (`close`: lower, right under the bar) or in a `row`; the ways `beside` each other or `stacked`; `bare` of the line
 * between them; in `small` type; and the room it takes: `air` or `mid` under the bar, `foot` down to the window's foot,
 * `whole` beside the bar's buttons too, `past` all at the right of them. The largest code times its worth wins, so no nicety
 * costs the code more than the worst of them is worth: 15%; `close` stands where nothing else does.
 * @type {Record<string, number>}
 */
const WAYS = {
  "over tall beside air": 1,
  "over tall stacked mid": 1,
  "over flat stacked mid": 0.99,
  "over flat stacked foot": 0.98,
  "over tall beside foot": 0.99,
  "column tall stacked mid": 0.95,
  "column flat stacked mid": 0.94,
  "over flat stacked whole": 0.97,
  "over flat stacked bare mid": 0.97,
  "over flat stacked bare foot": 0.96,
  "over flat stacked bare whole": 0.95,
  "left tall beside whole": 0.91,
  "left row beside whole": 0.905,
  "left flat beside whole": 0.9,
  "none tall beside whole": 0.87,
  "none flat beside whole": 0.865,
  "none flat stacked whole": 0.865,
  "small left row beside whole": 0.86,
  "small none tall beside whole": 0.867,
  "small none flat beside whole": 0.866,
  "small none flat stacked whole": 0.85,
  "small none flat stacked foot": 0.85,
  "small none flat beside past": 0.85,
  "small none flat stacked past": 0.85,
  "small none flat close beside foot": 0.7,
};
/** Nothing fits: the smallest, and the page scrolls. */
const LAST = "small none flat stacked mid scroll";

/** The sizes that follow the code's. @param {number} q @param {boolean} small @param {boolean} bare */
function sizes(q, small, bare) {
  const apart = Math.max(12, q * 0.03);
  return {
    type: small ? 15 : Math.min(Math.max(17, q * 0.046), Math.max(30, q * 0.0416)),
    apart,
    gap: (small ? 2 : 3) * apart,
    line: small || bare ? 0 : Math.max(15, q * 0.036),
  };
}

/**
 * The layout that leaves the code largest, by its worth.
 * @param {Parts} parts @param {Room} room @param {number} dpr @returns {Fit}
 */
export function arrange(parts, room, dpr) {
  const { w: W, h: H } = room;
  const under = room.bar + UNDER;
  const most = Math.max(MOST, Math.max(W, H) * WIDE);
  /** @param {string} fit @param {number} qr @param {number[]} pad @returns {Fit} */
  const drawn = (fit, qr, pad) => ({ fit, qr, pad, ...sizes(qr, fit.includes("small"), fit.includes("bare")) });
  let best = drawn(LAST, qrSize(SMALL, dpr), [under, room.right, room.bottom, room.left]);
  let score = 0;
  for (const [fit, worth] of Object.entries(WAYS)) {
    const has = (/** @type {string} */ word) => fit.includes(word);
    const [small, beside, none, whole, past] = ["small", "beside", "none", "whole", "past"].map(has);
    const full = whole || past;
    const steps = /** @type {Size} */ (
      parts.steps[
        `${small ? "small " : ""}${has("row") ? "row" : has("close") ? "flat close" : has("flat") ? "flat" : "tall"}`
      ]
    );
    const air = has("air") ? AIR : 0;
    const pad = [
      full ? room.top : has("close") ? room.bar + CLEAR : under + air,
      past ? Math.max(room.right, room.here) : room.right,
      full || has("foot") ? room.bottom : under + air,
      past ? room.back + CLEAR : room.left,
    ];
    const [top = 0, right = 0, foot = 0, left = 0] = pad;

    /** Whether the room holds it round a code of `q`. */
    const holds = (/** @type {number} */ q) => {
      const { type, apart, gap, line } = sizes(q, small ?? false, has("bare"));
      const mid = line ? 2 * gap + line : gap;
      const [h1, h2] = [parts.scan.w * type, parts.type.w * type];
      const head = Math.max(parts.scan.h, parts.type.h) * type;
      const card = { w: steps.w * type, h: steps.h * type };
      // Each way with its head, and the head's own part of its width and height.
      const a = { w: q, h: q };
      const b = { ...card };
      let w = 0;
      let h = 0;
      if (has("over")) {
        for (const [it, own] of /** @type {[Size, number][]} */ ([
          [a, h1],
          [b, h2],
        ])) {
          it.w = Math.max(it.w, own);
          it.h += head + apart;
        }
      } else if (has("left")) {
        a.w += h1 + apart;
        b.w += h2 + apart;
        b.h = Math.max(b.h, head);
      } else if (has("column")) {
        w = Math.max(h1, h2) + apart;
        b.h = Math.max(b.h, head);
      }
      if (beside) {
        // The card to type never makes the one to scan stand in the taller's room.
        if (b.h > a.h + 1 && !past) return false;
        w += a.w + mid + b.w;
        h = Math.max(a.h, b.h);
      } else {
        w += Math.max(a.w, b.w);
        h = a.h + mid + b.h;
      }
      if (w > W - left - right || h > H - top - foot) return false;
      if (!whole) return true;
      // Beside the bar's buttons: what starts above their foot stands clear of them.
      const from = top + (H - top - foot - h) / 2;
      const side = Math.max(room.back, room.here) + CLEAR;
      const edge = (W - w) / 2;
      const clear = (/** @type {number} */ y, /** @type {number} */ inset) =>
        y >= room.bar + CLEAR || edge + inset >= side;
      if (none) return clear(from, beside ? 0 : (w - q) / 2);
      if (has("left")) return clear(from, 0);
      return beside
        ? clear(from, Math.min(a.w - h1, b.w - h2) / 2) && clear(from + head + apart, 0)
        : clear(from, (w - h1) / 2) && clear(from + head + apart, (w - q) / 2);
    };

    const cap = Math.min(
      most,
      full ? Math.max(H * SHARE, LOW) : H * SHARE,
      beside ? Infinity : none ? Math.max(W * TABLET, Math.min(W * PHONE, PHONE_MOST)) : W * HIGH,
    );
    const least = qrSize(small ? SMALL : FLOOR, dpr);
    for (let q = qrSize(Math.max(cap, FLOOR), dpr); q >= least && q * worth > score; q = qrSize(q - 1, dpr)) {
      if (holds(q)) {
        score = q * worth;
        best = drawn(fit, q, pad);
      }
      if (q === least) break;
    }
  }
  return best;
}
