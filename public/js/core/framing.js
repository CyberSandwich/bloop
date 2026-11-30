// Whether a page is framed (ui.js isFramed): the headers forbid framing, this is the fallback for a browser that ignores
// them. Apart from the DOM so a test can run it.
// URL and location hostnames carry IPv6 in brackets.
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * A loopback page whose every ancestor is a loopback page: that cannot happen on the deployed origin, so it is no
 * clickjacking. Without `ancestorOrigins` (Firefox) or with an ancestor that is not a plain loopback origin, false.
 * @param {string} hostname @param {ArrayLike<string> | undefined} ancestors
 */
export const framedByLoopbackOnly = (hostname, ancestors) =>
  LOOPBACK.has(hostname) &&
  !!ancestors &&
  ancestors.length > 0 &&
  Array.from(ancestors).every((origin) => {
    try {
      return LOOPBACK.has(new URL(origin).hostname);
    } catch {
      return false;
    }
  });

/** @param {{top: unknown, self: unknown, location: {hostname: string, ancestorOrigins?: ArrayLike<string> | undefined}}} win */
export function isFramed(win) {
  try {
    if (win.top === win.self) return false;
  } catch {
    // a top window of another origin: framed
  }
  return !framedByLoopbackOnly(win.location.hostname, win.location.ancestorOrigins);
}
