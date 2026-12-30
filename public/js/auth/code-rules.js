// The code step's rules, apart from its DOM (code-entry.js) so a test can run them.

import { CODE } from "../core/copy-code-step.js";
import { MINUTE_MS } from "../shared/units.js";

// Mirrors the server's config for the visuals; the server decides what is valid.
export const TTL_MS = 10 * MINUTE_MS;
export const WAIT_MS = 30_000;
const TRIES = 5;
export const LENGTH = 6;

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
 * The line under the field for a code that did not pass: any failure here is one server answer, so which of three lines
 * reads from local state. A transport failure (`isTransport`) is not about the code and never gets here.
 * @param {{tries: number, expiresAt: number, now: number}} local
 */
export function codeFailure({ tries, expiresAt, now }) {
  if (now > expiresAt) return CODE.codeExpired;
  return tries >= TRIES ? CODE.codeTries : CODE.codeWrong;
}

/**
 * The clipboard's text, or null when the browser refuses or has none to give; asked only from a tap.
 * @param {{readText?: () => Promise<string>} | undefined} clipboard
 */
export async function clipboardText(clipboard) {
  try {
    return (await clipboard?.readText?.()) ?? null;
  } catch {
    return null;
  }
}
