// Bars lying down: a row each, its label on a line of its own, the bar under it with the votes at the right end.
// Lengths are measured against the largest. The round before has a bar of its own over it, and its votes left of these.
import { svg } from "../../core/svg.js";
import { alike, block, count, fade, LINE, pair, text, top, whole, widthOf } from "./frame.js";

/** Between a label and its bar, of the label's size. */
const AIR = 0.25;

/** @param {import("./frame.js").Row[]} rows @param {import("./frame.js").Box} box */
export default function bar(rows, { W, H }) {
  const step = H / (rows.length || 1);
  const size = Math.min(64, W * 0.09, step * 0.42);
  const most = top(rows);
  const wide = 20 + Math.max(0, ...rows.flatMap(pair).map(({ n }) => widthOf(count(n), size)));
  const full = W - wide * Math.max(1, ...rows.map((row) => pair(row).length));
  /** The labels at a share of the size, in as many lines as the row then has room for. @param {number} share */
  const set = (share) => {
    const lines = Math.max(1, Math.min(3, Math.floor(((step * 0.66) / (size * share) - AIR) / LINE)));
    return alike(rows, full, size * share, lines);
  };
  // The largest words of which none is cut.
  const names = [1, 0.8, 0.65, 0.5].map(set).find(whole) ?? set(1);
  return rows.flatMap((row, at) => {
    const fitted = names[at] ?? { size, lines: [] };
    // With the room between the words and their bar.
    const high = (fitted.lines.length * LINE + AIR) * fitted.size;
    // The bar takes what its row has left, so few answers still fill a tall space.
    const thick = Math.max(Math.min(56, step * 0.3), Math.min(420, step * 0.88 - high));
    const from = step * at + (step - high - thick) / 2;
    const bars = pair(row);
    const each = thick / bars.length;
    // Beside a bar too thin for them the votes take the height of the whole row.
    const mid = thick < size ? step * (at + 0.5) : from + high + thick / 2;
    return [
      block(0, from + (high - AIR * fitted.size) / 2, full, fitted, row),
      ...bars.flatMap(({ n, fill }, i) => {
        const y = from + high + each * i;
        const own = each * (bars.length > 1 ? 0.92 : 1);
        const place = { x: "0", y: `${y}`, height: `${own}`, rx: `${Math.min(8, each / 3)}` };
        const now = i === bars.length - 1;
        const look = {
          "text-anchor": "end",
          fill: `var(--${now ? "ink" : "muted"})`,
          "font-weight": now ? "600" : "400",
        };
        return [
          svg("rect", { ...place, width: `${full}`, fill: "var(--wash)" }),
          svg("rect", { ...place, width: `${(full * n) / most}`, fill, ...fade(row) }),
          text(now ? W : W - wide, mid, size, count(n), look),
        ];
      }),
    ];
  });
}
