// The wheel of names' rules: a list of names, which of them are taken off, and the last one drawn. The draw is made
// here, from the number the core hands over, so the big screen and the phone show what was drawn and draw nothing.
/** @import {Rules} from "../contract.js" */

/**
 * `names`: one a line, the same name twice stays twice. `off`: a "0" or a "1" for each, 1: taken off. `last`: the line
 * drawn last, -1: none. `at`: when, by the server's clock; a new time is a new draw.
 * @typedef {{names: string[]}} Setup
 * @typedef {{names: string, off: string, last: number, at: number}} State
 * @typedef {{do: "set" | "add", text: string, off: string, last: number} | {do: "off" | "on", i: number} | {do: "spin" | "all"}} Act
 */

export const MOST = { names: 300, name: 80 };
/** How long the big screen turns (ms); a second Spin within it draws nothing. */
export const SPIN_MS = 2500;
/** The state's bytes and an act's: the most the core takes. */
export const BYTES = { state: 8192, act: 1024 };

const encoder = new TextEncoder();
/** @param {unknown} value */
export const size = (value) => encoder.encode(JSON.stringify(value)).length;

/** A name as it is kept: one line, spaces trimmed, cut at the most; empty for none. @param {string} raw */
const nameOf = (raw) => [...raw.replace(/[\p{Cc}\p{Cs}\s]+/gu, " ").trim()].slice(0, MOST.name).join("").trim();

/** The names in pasted text, blank lines left out. @param {string} text */
export const namesIn = (text) =>
  text
    .split(/[\n\r\u2028\u2029]+/)
    .map(nameOf)
    .filter(Boolean);

/** @param {string} names a state's */
export const listOf = (names) => (names ? names.split("\n") : []);

/** The lines still on the wheel. @param {State} s */
export const leftOf = (s) => [...s.off].flatMap((flag, i) => (flag === "0" ? [i] : []));

/** How long (ms) the big screen still turns to the drawn name: till 0 no view says it. @param {State} s @param {number} now */
export const waitOf = (s, now) => (s.off[s.last] === "0" ? Math.max(0, Math.min(SPIN_MS, s.at + SPIN_MS - now)) : 0);

/** @param {string[]} names @returns {State} */
const fresh = (names) => ({ names: names.join("\n"), off: "0".repeat(names.length), last: -1, at: 0 });

/** Why this list cannot be taken, or null. @param {string[]} names */
export function refusal(names) {
  if (names.length > MOST.names) return `At Most ${MOST.names} Names`;
  // Room for the largest `last` and `at` a draw can write.
  const full = { ...fresh(names), last: MOST.names, at: Number.MAX_SAFE_INTEGER };
  return size(full) > BYTES.state ? "The Names Are Too Long Together" : null;
}

/** @param {State} s @param {string} off */
const withOff = (s, off) => (off === s.off ? s : { ...s, off });

/** @type {Rules<Setup, State, Act>} */
export default {
  id: "wheel",
  version: 1,
  limits: { state: BYTES.state, act: BYTES.act, undo: 20 },
  setup(raw) {
    const { names } = /** @type {Record<string, unknown>} */ (raw ?? {});
    if (!Array.isArray(names) || names.length > MOST.names || !names.every((n) => typeof n === "string")) return null;
    const read = names.map(nameOf).filter(Boolean);
    return refusal(read) ? null : { names: read };
  },
  load(raw) {
    const { names, off, last, at } = /** @type {Record<string, unknown>} */ (raw ?? {});
    if (typeof names !== "string" || typeof off !== "string" || !/^[01]*$/.test(off)) return null;
    const list = listOf(names);
    if (list.length !== off.length || list.length > MOST.names || list.some((n) => !n || nameOf(n) !== n)) return null;
    if (!Number.isInteger(last) || Number(last) < -1 || Number(last) >= list.length) return null;
    if (!Number.isFinite(at) || Number(at) < 0) return null;
    return { names, off, last: Number(last), at: Number(at) };
  },
  act(raw) {
    const { do: what, text, i, off, last } = /** @type {Record<string, unknown>} */ (raw ?? {});
    if (what === "spin" || what === "all") return { do: what };
    // `off`: a "1" for each of these names that is taken off; `last`: the line of the whole list drawn last. Neither has
    // to be there, and `apply` takes no more of them than fits.
    if (what === "set" || what === "add")
      return typeof text === "string" ? { do: what, text, off: String(off), last: Number(last) } : null;
    if (what === "off" || what === "on")
      return Number.isInteger(i) && Number(i) >= 0 && Number(i) < MOST.names ? { do: what, i: Number(i) } : null;
    return null;
  },
  start: ({ names }) => fresh(names),
  // The pasted names are in the state alone: Reset puts everybody back and clears the result.
  reset: (s) => ({ ...s, off: "0".repeat(s.off.length), last: -1 }),
  apply(s, a, env) {
    if (a.do === "set" || a.do === "add") {
      // A list put in place replaces the one there; names added join it.
      const was = a.do === "add" ? s : { ...fresh([]), at: s.at };
      const more = namesIn(a.text);
      const names = [...listOf(was.names), ...more];
      if (refusal(names)) return null;
      const off = was.off + more.map((_, i) => (a.off[i] === "1" ? "1" : "0")).join("");
      const next = { ...was, names: names.join("\n"), off, last: names[a.last] ? a.last : was.last };
      return next.names === s.names && next.off === s.off && next.last === s.last ? s : next;
    }
    if (a.do === "spin") {
      // Two quick taps draw once: the wheel is still turning for the first.
      if (s.last >= 0 && env.now >= s.at && env.now - s.at < SPIN_MS) return s;
      const left = leftOf(s);
      const last = left[Math.floor(env.rand * left.length)];
      return last === undefined ? null : { ...s, last, at: env.now };
    }
    if (a.do === "all") return withOff(s, "0".repeat(s.off.length));
    if (!("i" in a) || a.i >= s.off.length) return null;
    return withOff(s, `${s.off.slice(0, a.i)}${a.do === "off" ? "1" : "0"}${s.off.slice(a.i + 1)}`);
  },
};
