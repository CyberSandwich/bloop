// What a refused sign-in request says and where a sign-in goes next, apart from any DOM so a test can run them. The code step's own are code-rules.js.

import { COPY } from "../core/copy-auth.js";

/** How long passkey options asked for ahead of the tap are good: under the server's challenge lifetime (CHALLENGE_TTL_MS, 5 min, src/worker/auth/webauthn.ts). Written out: /invite and /report would load units.js for it alone. */
export const OPTIONS_FRESH_MS = 240_000;

/**
 * Where a sign-in goes next: the server's `next` when it is a path of this site, else the library. A second slash or
 * backslash, or any whitespace (a tab inside "/\t/host" is dropped by the URL parser), would make it another site.
 * @param {unknown} next
 */
export const landing = (next) => (typeof next === "string" && /^\/(?![/\\])[^\s\\]*$/.test(next) ? next : "/library");

const TRANSPORT = new Set(["offline", "rate_limited", "service_down", "internal", "network_blocked"]);
/** Whether a refusal is the network, the limit or the service (`internal` is its own 500) rather than the answer to what was typed. @param {string} error */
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
  if (error === "service_down" || error === "internal") return COPY.down;
  return fallback;
}
