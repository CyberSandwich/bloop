// The typed codes: their alphabet, length and input handling. Pure: shared by the browser and the Worker.

// 30 symbols: no 0 O 1 I L U. The first one tells the two kinds apart: a join code (join.js) starts with a digit, a
// pairing code with a letter. B, G, S and Z start neither: they are read for 8, 6, 5 and 2.
export const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 6;
export const PAIR_FIRST = "ACDEFHJKMNPQRTVWXY";
export const JOIN_FIRST = "23456789";

/**
 * @param {string} raw
 * @param {string} first the characters this kind starts with
 * @returns {string | null} upper-cased, spaces and dashes removed; O->0 is not mapped
 */
export function codeFrom(raw, first) {
  const s = raw.toUpperCase().replace(/[\s-]/g, "");
  const right = s.length === CODE_LENGTH && first.includes(s.charAt(0)) && [...s].every((c) => ALPHABET.includes(c));
  return right ? s : null;
}

/** The pairing code in it, or null. @param {string} raw */
export const pairCode = (raw) => codeFrom(raw, PAIR_FIRST);

/** The short address of a pairing code, in capitals as the QR code holds it: `/A/K7MQ9X`, which leads where `/a?c=K7MQ9X` does. @param {string} code */
export const codePath = (code) => `/A/${code}`;

/** The pairing code whose short address `text` starts with, in letters of any size, or null. @param {string} text */
export const pathCode = (text) => pairCode(/^\/a\/(\w{6})(?![\w/-])/i.exec(text)?.[1] ?? "");

/**
 * @param {string} code
 * @returns {string} "K7M Q9X"
 */
export function format(code) {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}
