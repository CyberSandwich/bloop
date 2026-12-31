// Questions as plain lines, typed or pasted: the question, then an answer on each line, the right ones with a star. An empty
// line starts the next question. One line alone asks for a short text.
/** @import {Question} from "./rules.js" */

/** What no line holds: control signs, line ends, and signs that turn the writing round. */
export const MARKS = /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
const ALL_MARKS = new RegExp(MARKS.source, "gu");
const STAR = /^\*\s*/;
/** "- ", "a) ", "3. ": taken off when every answer has one, as lists pasted from elsewhere do; letters and numbers only in
 * their order from the first, so "E. coli" keeps its name. */
const BULLET = /^(?:[-\u2022\u2013]|([a-z]|\d{1,2})[.)])\s+/i;
/** @param {string} answer @param {number} i */
const marked = (answer, i) => {
  const [mark, sign] = BULLET.exec(answer) ?? [];
  return !!mark && [undefined, String.fromCharCode(97 + i), String(i + 1)].includes(sign?.toLowerCase());
};

/** @param {string} raw */
const tidy = (raw) => raw.replace(ALL_MARKS, " ").replace(/\s+/g, " ").trim();

/**
 * @param {string} text @param {boolean} [many] whether the first, a question being changed, took several answers: no line says so
 * @returns {Question[]} not judged: rules.js says what is too long or too many
 */
export const questionsOf = (text, many = false) =>
  text
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .split(/\n[^\S\n]*\n/)
    .map((block) => block.split("\n").map(tidy).filter(Boolean))
    .filter((lines) => lines.length > 0)
    .map(([question = "", ...rest], at) => {
      const bare = rest.map((answer) => answer.replace(STAR, ""));
      const listed = bare.every(marked);
      const options = listed ? bare.map((answer) => answer.replace(BULLET, "")) : bare;
      const stars = rest.flatMap((answer, i) => (STAR.test(answer) ? [i] : []));
      // A star before every answer is a list's own mark.
      const right = stars.length < rest.length ? stars : [];
      const several = many && at === 0 && options.length > 0;
      return { text: question, options, right, many: several || right.length > 1 };
    });

/** A question as such lines, to be changed. @param {Pick<Question, "text" | "options" | "right">} question */
export const linesOf = ({ text, options, right }) =>
  [text, ...options.map((answer, i) => (right.includes(i) ? `*${answer}` : answer))].join("\n");
