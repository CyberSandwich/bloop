// Columns standing: the votes on top, the label under each, the round before at its left. More answers than fit side by
// side, or one whose label is cut there, lie down as bars.
import { svg } from "../../core/svg.js";
import bar from "./bar.js";
import { alike, block, count, fade, LINE, pair, text, top, whole } from "./frame.js";

/** From here on upright columns squeeze their labels. */
const FLAT = 7;

/** @param {import("./frame.js").Row[]} rows @param {import("./frame.js").Box} box */
export default function column(rows, { W, H }) {
  const slot = W / (rows.length || 1);
  const size = Math.min(44, slot / 5, H / 12);
  const room = slot - 12;
  const names = alike(rows, room, size, 3, 0);
  if (rows.length >= FLAT || !whole(names)) return bar(rows, { W, H });
  const foot = H - Math.max(1, ...names.map((n) => n.lines.length * n.size * LINE)) - 16;
  const tall = foot - size * 2;
  const wide = Math.min(200, slot * 0.7);
  const most = top(rows);
  return rows.flatMap((row, at) => {
    const mid = slot * (at + 0.5);
    const bars = pair(row);
    const each = wide / bars.length;
    const name = names[at] ?? { size, lines: [] };
    const under = foot + 8 + (name.lines.length * name.size * LINE) / 2;
    return [
      ...bars.flatMap(({ n, fill }, i) => {
        const x = mid - wide / 2 + each * i;
        const high = (tall * n) / most;
        const place = { x: `${x}`, width: `${each * (bars.length > 1 ? 0.94 : 1)}`, rx: "8" };
        const look = { "text-anchor": "middle", "font-weight": i === bars.length - 1 ? "600" : "400" };
        return [
          svg("rect", { ...place, y: `${foot - tall}`, height: `${tall}`, fill: "var(--wash)" }),
          svg("rect", { ...place, y: `${foot - high}`, height: `${high}`, fill, ...fade(row) }),
          text(x + each / 2, foot - high - size, Math.min(size, each / 2), count(n, 1000), look),
        ];
      }),
      block(mid - room / 2, under, room, name, row),
    ];
  });
}
