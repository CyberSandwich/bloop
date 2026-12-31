// What a refused sign-in request says, where a sign-in goes next and what it holds between two requests, apart from any DOM so
// a test can run them. The code step's own are code-rules.js.

import { COPY } from "../core/copy-auth.js";

/**
 * A mailed code's challenge: the code is verified against the one held, and a new code swaps it.
 * @template {{ok: boolean, error?: string}} V
 * @template {{ok: boolean, error?: string, value?: any}} R
 * @param {string} first
 * @param {() => Promise<R>} request asks for a new code
 * @param {(challengeId: string, code: string) => Promise<V>} verify
 */
export function mailed(first, request, verify) {
  let id = first;
  return {
    /** @param {string} code */
    submit: (code) => verify(id, code),
    resend: async () => {
      const again = await request();
      if (again.ok) id = again.value.challengeId;
      return again;
    },
  };
}

/**
 * Where a sign-in goes next: the server's `next` when it is a path of this site, else the library. A second slash or
 * backslash, or any whitespace (a tab inside "/\t/host" is dropped by the URL parser), would make it another site.
 * @param {unknown} next
 */
export const landing = (next) => (typeof next === "string" && /^\/(?![/\\])[^\s\\]*$/.test(next) ? next : "/library");

const TRANSPORT = new Set([
  "offline",
  "rate_limited",
  "service_down",
  "internal",
  "network_blocked",
  "turnstile_failed",
]);
/** Whether a refusal is the network, the limit, the service (`internal` is its own 500) or the bot check rather than the answer to what was typed. @param {string} error */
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
  if (error === "network_blocked") return COPY.blocked;
  if (error === "turnstile_failed") return COPY.checkFailed;
  if (error === "service_down" || error === "internal") return COPY.down;
  return fallback;
}
