// Typed code entry helpers, apart from format.js so /code loads no icon table.
import { CODE_LENGTH, format, JOIN_FIRST, PAIR_FIRST, pairCode, pathCode } from "../shared/codes.js";
import { joinCode, joinLink } from "../shared/join.js";

/** The letters and digits of a text, upper case, no more than a code has. @param {string} raw */
const signs = (raw) =>
  raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, CODE_LENGTH);

/**
 * What a person typed, as it should read in the field: upper case, two groups ("K7M Q9X").
 * @param {string} raw
 */
export function typedCode(raw) {
  const s = signs(raw);
  return s.length > 3 ? format(s) : s;
}

/** The code the server accepts for what was typed, or null. @param {string} raw */
export const typedValid = (raw) => pairCode(raw) ?? joinCode(raw);

/** Whether a code can start so: B, G, S and Z start none (shared/codes.js). @param {string} raw */
export const typedStart = (raw) => (PAIR_FIRST + JOIN_FIRST).includes(raw.charAt(0));

/** The tail of a join link in the text, its case kept, or null. @param {string} text */
export const pastedLink = (text) => joinLink(/\/j\/([\w-]{32})(?![\w-])/.exec(text)?.[1] ?? "");

/**
 * The code in a text: a link's, else the last run shaped like one with a digit in it, one in capitals first; else one in
 * capitals and two groups; else a text that is a code and nothing more. A sentence holds none.
 * @param {string} text
 * @param {string} host this site's own, the only one whose short address (`https://bloop.here/A/K7MQ9X`) holds a code: any
 *   other site's link can end in a word like one.
 */
export function pastedCode(text, host) {
  const [, own = ""] = text.split(new RegExp(`(?<![\\w./-])(?:https?://)?${host.replaceAll(".", "\\.")}(?=/)`, "i"));
  const linked = /(?:\/j\/|[?&]c=)(\w{6})(?![\w-])/.exec(text)?.[1] ?? pathCode(own) ?? "";
  // Each run is looked for from every word on, so a short word before a code does not take half of it.
  // An address is no sentence: what is in one counts as a link's code or not at all.
  const words = text.replace(/https?:\/\/\S+/gi, " ");
  const runs = [...words.matchAll(/(?=\b(\w{3}[ -]?\w{3})\b)/g)].map(([, run = ""]) => run).filter(typedValid);
  runs.reverse();
  const numbered = runs.filter((run) => /\d/.test(run));
  const found =
    numbered.find((run) => run === run.toUpperCase()) ??
    numbered[0] ??
    runs.find((run) => /^[A-Z]{3} [A-Z]{3}$/.test(run));
  return typedValid(linked) ?? typedValid(found ?? text);
}
