// What counts as an answer to a question put to an audience. Pure: the Crowd judges by it, the phone asks it before sending.

/** A typed answer's most characters. */
export const SAID_MAX = 40;
/** Letters, digits and spaces: no link can be typed. Four marks on one letter are no writing. */
const SAID = /^(?!.*\p{M}{4})[\p{L}\p{M}\p{Nd} ]+$/u;
/** Letters that show nothing. */
const UNSEEN = /\p{Default_Ignorable_Code_Point}/u;

/** A typed answer as it is stored, or null: not taken. @param {unknown} raw */
export function saidOf(raw) {
  if (typeof raw !== "string" || raw.length > 4 * SAID_MAX) return null;
  const said = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  return [...said].length <= SAID_MAX && SAID.test(said) && !UNSEEN.test(said) ? said : null;
}

/** What makes two typed answers the same one. @param {string} said */
export const sameSaid = (said) => said.toLowerCase();

/**
 * The answer as it is stored, or null: not one to this question. A choice is the numbers of the options, in order.
 * @param {{options: number, many: boolean}} ask `options` 0: one short text @param {unknown} raw
 * @returns {number[] | string | null}
 */
export function answerOf({ options, many }, raw) {
  if (options === 0) return saidOf(raw);
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > (many ? options : 1)) return null;
  if (!raw.every((n) => Number.isInteger(n) && n >= 0 && n < options) || new Set(raw).size !== raw.length) return null;
  return [...raw].sort((a, b) => a - b);
}
