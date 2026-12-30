// How often a page or an item was opened: a number and a line, never who. A day that was not counted is a gap in the line,
// never a zero.

import { row } from "../auth/cards.js";
import { PAGE as T } from "../core/copy-page.js";

/** The line's box: a day a unit wide, this high. */
const HIGH = 40;

/** @param {(number | null)[]} days @param {string} label */
function line(days, label) {
  const top = Math.max(1, ...days.map((n) => n ?? 0));
  const counted = (/** @type {number} */ i) => days[i] !== null && days[i] !== undefined;
  const d = days
    .map((n, i) => {
      if (n === null) return "";
      const y = HIGH - 2 - ((HIGH - 4) * n) / top;
      // A day alone between two gaps is a dot: a line of no length draws nothing.
      return `${counted(i - 1) ? "L" : "M"}${i} ${y}${counted(i - 1) || counted(i + 1) ? "" : "h0.01"}`;
    })
    .join("");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const attrs = {
    class: "owner-spark",
    viewBox: `0 0 ${Math.max(1, days.length - 1)} ${HIGH}`,
    preserveAspectRatio: "none",
    role: "img",
    "aria-label": label,
  };
  for (const [name, value] of Object.entries(attrs)) svg.setAttribute(name, value);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

/** The number over its line. @param {(number | null)[]} days */
export function opensPart(days) {
  if (days.every((n) => n === null)) return [row({ name: T.opensNone, line: T.opensNoneLine })];
  const total = T.opens(days.reduce((/** @type {number} */ sum, n) => sum + (n ?? 0), 0));
  const span = T.opensLine(days.length);
  return [row({ name: total, line: span }), line(days, `${total}, ${span}`)];
}
