// Whether a request was made on this machine. Every TEST_TIMING, DEV_MAILBOX or DEV_LOCAL relaxation needs this as well
// as its flag, and config refuses each flag unless PUBLIC_ORIGIN is a local address, so a deployed Worker never relaxes.
import { isLocalOrigin } from "../config/core.ts";
import { clientIp } from "../http.ts";

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * A local hostname, and a client address that is absent or loopback. Behind Cloudflare's edge CF-Connecting-IP is the
 * real client address; `wrangler dev` sets it to the loopback caller. Trap: in front of `wrangler dev` nothing stops a
 * caller from omitting or forging the header, so a dev server exposed to the LAN is protected only by its 127.0.0.1
 * bind (`npm run dev`), never by this check.
 */
export function isLocalRequest(request: Request): boolean {
  const ip = clientIp(request);
  return isLocalOrigin(request.url) && (ip === null || LOOPBACK.has(ip));
}

/** TEST_TIMING in force for this request. */
export const testRelaxed = (request: Request, config: { testTiming: boolean }): boolean =>
  config.testTiming && isLocalRequest(request);

/** DEV_LOCAL in force for this request: the one predicate every local dev-loop relaxation asks. */
export const devRelaxed = (request: Request, config: { devLocal: boolean }): boolean =>
  config.devLocal && isLocalRequest(request);
