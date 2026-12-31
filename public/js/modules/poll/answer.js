// An answer's row, the same on the big screen, the owner's phone and everybody's: its letter, its words, a tick when it is
// right, and once the result is out how many chose it.
import { el } from "../../core/ui.js";

/**
 * @param {string} words @param {number} i its place among the answers
 * @param {{right?: number[], counts?: number[]}} [known] what this view may show of it
 */
export const answerRow = (words, i, { right, counts } = {}) => [
  el("span", { class: "poll-letter" }, [String.fromCharCode(65 + i)]),
  el("span", { class: "poll-words" }, [`${right?.includes(i) ? "✓ " : ""}${words}`]),
  ...(counts ? [el("span", { class: "poll-n" }, [String(counts[i] ?? 0)])] : []),
];
