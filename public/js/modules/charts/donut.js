// A ring and its key, side by side in a wide space, one over the other in a tall one, with each answer's share of all
// votes; how many there are is the page's to say. A slice is a stroked circle measured in hundredths, so one answer with
// every vote is a whole ring with no arc to work out.
import { svg } from "../../core/svg.js";
import column from "./column.js";
import { fade, key, letter, text } from "./frame.js";

/** One each for twelve answers, so no two look alike: pale ones first, then dark ones, which take white letters. */
const PALE = ["--robin", "--mint", "--amber", "--rose", "--g1"];
const DARK = ["--robin-deep", "--mint-ink", "--g2", "--amber-ink", "--rose-ink", "--lead", "--robin-ink"];
const COLORS = [...PALE, ...DARK];

/** @param {import("./frame.js").Row[]} rows @param {import("./frame.js").Box} box */
export default function donut(rows, { W, H }) {
  // Two rounds are compared by length: nobody reads the difference of two rings.
  if (rows.some((row) => row.was !== null)) return column(rows, { W, H });
  const flat = W >= H;
  const side = flat ? Math.min(H, W * 0.42) : Math.min(W, H * 0.42);
  const x = flat ? side / 2 : W / 2;
  const y = flat ? H / 2 : side / 2;
  const r = side * 0.34;
  const ring = { cx: `${x}`, cy: `${y}`, r: `${r}`, fill: "none", "stroke-width": `${side * 0.25}` };
  const small = side * 0.07;
  const sum = rows.reduce((all, row) => all + row.n, 0);
  const color = (/** @type {number} */ i) => `var(${COLORS[i % COLORS.length]})`;
  const share = (/** @type {number} */ n) => (sum ? (100 * n) / sum : 0);
  let from = 0;
  const slices = rows.flatMap((row) => {
    const part = share(row.n);
    if (!part) return [];
    // A hair of ground between two slices; a whole ring has none.
    const cut = part < 100 ? Math.min(0.5, part / 2) : 0;
    const turn = 2 * Math.PI * ((from + part / 2) / 100);
    const slice = svg("circle", {
      ...ring,
      stroke: color(row.i),
      pathLength: "100",
      "stroke-dasharray": `${part - cut} ${100 - part + cut}`,
      "stroke-dashoffset": `${-from}`,
      transform: `rotate(-90 ${x} ${y})`,
      ...fade(row),
    });
    from += part;
    if (part < 4) return [slice];
    const pale = row.i % COLORS.length < PALE.length || fade(row).opacity;
    const ink = pale ? "var(--ink)" : "var(--surface)";
    const look = { "text-anchor": "middle", "font-weight": "600", fill: ink };
    return [slice, text(x + r * Math.sin(turn), y - r * Math.cos(turn), small, letter(row.i), look)];
  });
  // Whole numbers that add up to 100: what rounding down leaves goes to those that lost the most by it.
  const lost = (/** @type {import("./frame.js").Row} */ row) => share(row.n) % 1;
  const left = Math.round(rows.reduce((all, row) => all + lost(row), 0));
  const up = [...rows].sort((a, b) => lost(b) - lost(a)).slice(0, left);
  const box = flat ? { x: side + 20, y: 0, w: W - side - 20, h: H } : { x: 0, y: side, w: W, h: H - side };
  return [
    svg("circle", { ...ring, stroke: "var(--wash)" }),
    ...slices,
    ...key(rows, box, (row) => ({ fill: color(row.i), after: `${Math.floor(share(row.n)) + +up.includes(row)}%` })),
  ];
}
