// What the charts draw with. Labels are strangers' words: they go in as text nodes, never as markup. No sheet and no
// style attribute (the page rules refuse one): colors are tokens in presentation attributes. A label is estimated, cut
// and then held in a box of its own that clips, so no script or wide letter runs into its neighbor.
import { svg } from "../../core/svg.js";

/** The picture's measure, in the shape of the space it is given (index.js). */
/** @typedef {{W: number, H: number}} Box */

/** `counts`: an answer, its votes, and those of the round before if there was one, in the owner's order. `right`: the
 * answer of a quiz that is right, or all of them. */
/** @typedef {{counts: [string, number, number?][], right?: string | string[]}} Data */
/** `was`: null with no round before. @typedef {{label: string, n: number, was: number | null, i: number, right: boolean, told: boolean}} Row
 * `told`: the right answer of the question is out. */

/** @param {unknown} n */
const votes = (n) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);
/** @param {Data} data @returns {Row[]} */
export const rowsOf = ({ counts, right = [] }) => {
  const good = [right].flat();
  return counts.map(([label, n, was], i) => ({
    label: String(label),
    n: votes(n),
    was: was === undefined ? null : votes(was),
    i,
    right: good.includes(label),
    told: good.length > 0,
  }));
};

/** The largest count, never 0: it is divided by. @param {Row[]} rows */
export const top = (rows) => Math.max(1, ...rows.flatMap((r) => [r.n, r.was ?? 0]));

/** A row's votes as they are drawn side by side: those of the round before, in grey, then those of now. @param {Row} row */
export const pair = ({ n, was }) => [
  ...(was === null ? [] : [{ n: was, fill: "var(--g2)" }]),
  { n, fill: "var(--robin)" },
];

/** Once the right answer is told the others step back. @param {Row} row @returns {Record<string, string>} */
export const fade = ({ right, told }) => (told && !right ? { opacity: "0.25" } : {});

/** A, B, C: what ties a slice or a column to its label without color. @param {number} i */
export const letter = (i) => String.fromCharCode(65 + (i % 26));

const SHORT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
/** @param {number} n @param {number} [from] short form from here on */
export const count = (n, from = 10_000) => (n < from ? n.toLocaleString("en-US") : SHORT.format(n));

/**
 * Widths in em, a little over Inter's, so a label is cut early rather than clipped; East Asian signs and emoji are a
 * full square. @type {[RegExp, number][]}
 */
const WIDTHS = [
  [/[WM\u2e80-\u{10ffff}]|\x40/u, 1],
  [/[mw%]/, 0.9],
  [/[ijlI .,:;'!|]/, 0.28],
  [/[frt()/-]/, 0.42],
  [/\p{Lu}|✓/u, 0.76],
];
/** @param {string} c */
const em = (c) => WIDTHS.find(([sign]) => sign.test(c))?.[1] ?? 0.6;
/** @param {string} words @param {number} size */
export const widthOf = (words, size) => Array.from(words).reduce((sum, c) => sum + em(c) * size, 0);

/** Cut by whole code points, back to the end of a word where there is one. @param {string} words @param {number} width @param {number} size */
export function cut(words, width, size) {
  if (widthOf(words, size) <= width) return words;
  const kept = Array.from(words);
  while (kept.length && widthOf(`${kept.join("")}…`, size) > width) kept.pop();
  const part = kept.join("");
  const space = part.lastIndexOf(" ");
  const whole = space < 1 || words.charAt(part.length) === " " ? part : part.slice(0, space);
  return `${whole.trimEnd()}…`;
}

/** A word with the space after it. East Asian writing may turn a line at any sign. */
const WORD = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]\s*|[^\s\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]+\s*/g;
/** From an answer's letter to its words, of their size. */
const HANG = 1.45;
/** How small a label gets, of its size, before it is cut. */
const FLOOR = 0.7;

/** @param {string[]} parts @param {number} width @param {number} size */
const flow = (parts, width, size) =>
  parts.reduce((/** @type {string[]} */ lines, part) => {
    const last = lines.at(-1);
    if (last !== undefined && widthOf((last + part).trimEnd(), size) <= width) lines[lines.length - 1] = last + part;
    else lines.push(part);
    return lines;
  }, []);

/**
 * A row's label in at most `most` lines: turned between words, else smaller down to the floor, else cut. A right answer's
 * tick is held to its first word, as in an answer's row (poll/answer.js): never told by color alone.
 * @param {Row} row @param {number} width @param {number} size @param {number} most
 * @param {number} hang what the letter takes, of the size, in a column before the lines (`HANG`); 0: it stands in the first
 *   one (a picture folds plain spaces into one, never an en space)
 * @param {boolean} [right] @param {number} [floor] 1: at this size and no other
 */
function wrap(row, width, size, most, hang, right = row.right, floor = FLOOR) {
  const parts = row.label.trim().match(WORD) ?? [""];
  parts[0] = (hang ? "" : `${letter(row.i)} \u2002`) + (right ? "✓ " : "") + parts[0];
  for (let step = 0; ; step++) {
    const smaller = size * (1 - ((1 - floor) * step) / 3);
    const room = width - hang * smaller;
    const lines = flow(parts, room, smaller);
    const fits = lines.length <= most && lines.every((line) => widthOf(line.trimEnd(), smaller) <= room);
    if (!fits && step < 3) continue;
    if (lines.length > most) lines.splice(most - 1, lines.length, lines.slice(most - 1).join(""));
    return { size: smaller, lines: lines.map((line) => cut(line.trimEnd(), room, smaller)), hang };
  }
}

/**
 * @param {number} x @param {number} y the middle of the line @param {number} size @param {string} words
 * @param {Record<string, string>} [attrs]
 */
export const text = (x, y, size, words, attrs = {}) =>
  svg(
    "text",
    {
      x: `${x}`,
      y: `${y}`,
      "font-size": `${size}`,
      "dominant-baseline": "central",
      fill: "var(--ink)",
      "font-variant-numeric": "tabular-nums",
      ...attrs,
    },
    [words],
  );

/** A line's height, of its size. */
export const LINE = 1.25;

/**
 * A row's wrapped lines in a box of their own, around the middle `y`: all of them beside its letter, or, where that is in
 * the first one, each in the middle. A right answer is bold.
 * @param {number} x @param {number} y @param {number} width
 * @param {{size: number, lines: string[], hang?: number}} fitted @param {Row} row
 */
export function block(x, y, width, { size, lines, hang }, row) {
  const high = lines.length * size * LINE;
  const look = { "font-weight": row.right ? "600" : "400", ...(!hang && { "text-anchor": "middle" }) };
  const from = hang ? hang * size : width / 2;
  return svg("svg", { x: `${x}`, y: `${y - high / 2}`, width: `${width}`, height: `${high}` }, [
    ...(hang ? [text(0, (size * LINE) / 2, size, letter(row.i), look)] : []),
    ...lines.map((words, i) => text(from, size * LINE * (i + 0.5), size, words, look)),
  ]);
}

/**
 * Every row's label in one size, that of the longest. Measured with a tick each, so nothing moves when the right one is
 * told. @param {Row[]} rows @param {number} width @param {number} size @param {number} most @param {number} [hang]
 */
export function alike(rows, width, size, most, hang = HANG) {
  const least = Math.min(size, ...rows.map((row) => wrap(row, width, size, most, hang, true).size));
  return rows.map((row) => wrap(row, width, least, most, hang, row.right, 1));
}
/** Whether none of them is cut. @param {{lines: string[]}[]} labels */
export const whole = (labels) => labels.every(({ lines }) => lines.every((line) => !line.endsWith("…")));

/**
 * Letters with their words, a row each.
 * @param {Row[]} rows @param {{x: number, y: number, w: number, h: number}} box
 * @param {(row: Row) => {fill: string, after: string}} mark a swatch of the row's color, words at the end of its row
 */
export function key(rows, { x, y, w, h }, mark) {
  const step = Math.min(160, h / (rows.length || 1));
  const size = Math.min(40, step * 0.6);
  return rows.flatMap((row, at) => {
    const mid = y + h / 2 + step * (at + 0.5 - rows.length / 2);
    const { fill, after } = mark(row);
    const room = w - size - 30 - widthOf(after, size);
    const most = Math.max(1, Math.min(3, Math.floor(step / (size * LINE))));
    return [
      svg("rect", {
        ...{ x: `${x}`, y: `${mid - size / 2}`, width: `${size}`, height: `${size}`, rx: "6", fill },
        ...fade(row),
      }),
      block(x + size + 14, mid, room, wrap(row, room, size, most, HANG), row),
      text(x + w - 8, mid, size, after, { "text-anchor": "end" }),
    ];
  });
}
