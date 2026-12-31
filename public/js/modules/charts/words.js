// Words as a cloud: the more often said the larger, the first in the middle and the rest around it, each in the nearest free
// place on a spiral. What stands keeps its place when one more word comes or one goes; only a word that finds no room, or
// one said more often than the first, lays all of them anew. The page's table holds the counts.
import { cut, LINE, text, top, widthOf } from "./frame.js";

/** The kit's dark tones: each reads as words on the light ground. */
const INKS = ["--ink", "--robin-ink", "--mint-ink", "--amber-ink", "--rose-ink", "--lead"];
/** Under so many the most said word is not yet a loud one. */
const FEW = 5;
/** @typedef {{word: string, size: number, x: number, y: number, w: number, h: number}} Place */
/** What stands on each host. @type {WeakMap<object, {key: string, grow: number, places: Place[]}>} */
const stood = new WeakMap();

/** By its letters, so a word keeps its color whatever comes beside it. @param {string} word */
const ink = (word) => `var(${INKS[Array.from(word).reduce((sum, c) => sum + c.charCodeAt(0), 0) % INKS.length]})`;

/** @param {import("./frame.js").Row[]} rows @param {import("./frame.js").Box} box @param {object} host */
export default function words(rows, { W, H }, host) {
  const most = Math.max(FEW, top(rows));
  const sorted = [...rows].sort((a, b) => b.n - a.n);

  /** The nearest free place to the middle. @param {Place[]} places @param {string} word @param {number} size @returns {Place | null} */
  function placed(places, word, size) {
    const [w, h] = [widthOf(word, size) + size * 0.3, size * LINE];
    for (let turn = 0; turn < 90; turn += 0.15) {
      const x = W / 2 + ((W * turn) / 170) * Math.cos(turn);
      const y = H / 2 + ((H * turn) / 170) * Math.sin(turn);
      const inside = x >= w / 2 && x + w / 2 <= W && y >= h / 2 && y + h / 2 <= H;
      if (inside && !places.some((p) => Math.abs(p.x - x) * 2 < p.w + w && Math.abs(p.y - y) * 2 < p.h + h))
        return { word, size, x, y, w, h };
    }
    return null;
  }

  /** All words, with those of `kept` where they were; null: not all of them fit at `grow`. @param {number} grow @param {Place[]} kept */
  function laid(grow, kept) {
    const all = sorted.map((row) => {
      const word = cut(row.label, 30, 1);
      return { word, size: Math.min((34 + (106 * row.n) / most) * grow, (W * 0.9) / (widthOf(word, 1) || 1)) };
    });
    const places = kept.filter((p) => all.some(({ word, size }) => word === p.word && size === p.size));
    for (const { word, size } of all) {
      if (places.some((p) => p.word === word)) continue;
      const place = placed(places, word, size);
      if (!place) return null;
      places.push(place);
    }
    return places;
  }

  const key = `${W} ${H} ${most}`;
  const before = stood.get(host);
  let grow = before?.key === key ? before.grow : 1;
  let places = laid(grow, before?.key === key ? before.places : []);
  if (!places) grow = 1;
  while (!places && grow > 0.05) {
    places = laid(grow, []);
    if (!places) grow *= 0.85;
  }
  stood.set(host, { key, grow, places: places ?? [] });
  return (places ?? []).map(({ word, size, x, y }) =>
    text(x, y, size, word, { "text-anchor": "middle", "font-weight": "600", fill: ink(word) }),
  );
}
