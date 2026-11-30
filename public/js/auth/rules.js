// The code step's rules, apart from its DOM (code-entry.js) so a test can run them.

import { COPY } from "../core/copy-auth.js";
import { MINUTE_MS } from "../shared/units.js";

// Mirrors the server's config for the visuals; the server decides what is valid.
export const TTL_MS = 10 * MINUTE_MS;
export const WAIT_MS = 30_000;
const TRIES = 5;
export const LENGTH = 6;

/**
 * Where a sign-in goes next: the server's `next` when it is a path of this site, else the library. A second slash or
 * backslash, or any whitespace (a tab inside "/\t/host" is dropped by the URL parser), would make it another site.
 * @param {unknown} next
 */
export const landing = (next) => (typeof next === "string" && /^\/(?![/\\])[^\s\\]*$/.test(next) ? next : "/library");

/** The digits of what was typed or pasted. @param {string} raw */
export const digitsOf = (raw) => raw.replace(/\D/g, "").slice(0, LENGTH);
/** @param {string} d */
export const grouped = (d) => (d.length > 3 ? `${d.slice(0, 3)} ${d.slice(3)}` : d);
/** "0:30" for the time left. @param {number} ms */
export function clock(ms) {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * The line for a failed answer: transport failures say so; any other failure is one server answer, so which of three
 * lines reads from local state.
 * @param {string} error @param {{tries: number, expiresAt: number, now: number}} local
 */
export function codeFailure(error, { tries, expiresAt, now }) {
  if (error === "offline") return COPY.offline;
  if (error === "rate_limited") return COPY.limited;
  if (error === "service_down") return COPY.down;
  if (now > expiresAt) return COPY.codeExpired;
  return tries >= TRIES ? COPY.codeTries : COPY.codeWrong;
}
