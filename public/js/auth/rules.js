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
 * The line under the field for a code that did not pass: any failure here is one server answer, so which of three lines
 * reads from local state. A transport failure (`isTransport`) is not about the code and never gets here.
 * @param {{tries: number, expiresAt: number, now: number}} local
 */
export function codeFailure({ tries, expiresAt, now }) {
  if (now > expiresAt) return COPY.codeExpired;
  return tries >= TRIES ? COPY.codeTries : COPY.codeWrong;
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

const TRANSPORT = new Set(["offline", "rate_limited", "service_down"]);
/** Whether a refusal is the network, the limit or the service rather than the answer to what was typed. @param {string} error */
export const isTransport = (error) => TRANSPORT.has(error);

/**
 * The sentence for a refused request: the network, the address, the rate limit or the service; any other code reads as
 * `fallback`.
 * @param {string} error @param {string} [fallback]
 */
export function refusalLine(error, fallback = COPY.blocked) {
  if (error === "email_invalid") return COPY.emailInvalid;
  if (error === "offline") return COPY.offline;
  if (error === "rate_limited") return COPY.limited;
  if (error === "service_down") return COPY.down;
  return fallback;
}

/**
 * Runs a write; one answered `reauth_required` asks for a fresh proof and runs once more, and never a third time. A
 * canceled proof returns the first answer, and nothing ran again.
 * @template {{ok: boolean, error?: string}} R
 * @param {() => Promise<R>} call @param {() => Promise<boolean>} prove
 * @returns {Promise<R>}
 */
export async function withStepUp(call, prove) {
  const first = await call();
  if (first.ok || first.error !== "reauth_required") return first;
  return (await prove()) ? call() : first;
}
