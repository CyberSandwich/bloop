// Which address a link may have (LINK-03): the Worker's for all it asks or shows, and the page's for a link it keeps
// itself. A Worker cannot resolve a name before it connects, so the guard judges the address it is given: https on 443
// only, no credentials, no IP literal of any kind, no private-use or own-zone name. Every redirect hop and every
// discovered image address passes it again (src/worker/library/links.ts).

/**
 * Hosts and zones that are bloop's own, each with everything under it: a fetch of one is a request to ourselves.
 * @typedef {{zones: readonly string[]}} OwnHosts
 */

/** Names only a private network resolves, and the platform hosts a link must never reach through us. */
const PRIVATE_SUFFIXES = ["localhost", "local", "internal", "lan", "home.arpa"];
const PLATFORM_SUFFIXES = ["workers.dev", "r2.cloudflarestorage.com", "r2.dev"];

/** @param {string} host @param {string} zone */
const under = (host, zone) => host === zone || host.endsWith(`.${zone}`);

/** @param {string | null | undefined} origin */
const hostOf = (origin) => {
  try {
    return origin ? new URL(origin).hostname : null;
  } catch {
    return null;
  }
};

/**
 * What counts as own: the app and file hosts and their registrable zone (the last two labels, so `files.example.com`
 * and `www.example.com` are both inside `example.com`), and the R2 endpoint.
 * @param {readonly (string | null | undefined)[]} origins
 * @returns {OwnHosts}
 */
export function ownHostsOf(origins) {
  /** @type {Set<string>} */
  const zones = new Set();
  for (const host of origins.map(hostOf)) {
    if (host) zones.add(host.split(".").slice(-2).join("."));
  }
  return { zones: [...zones] };
}

/**
 * Whether `url` may not be asked or shown: not https on 443, a login in it, an IP literal, a private-network name, or ours.
 * @param {URL} url
 * @param {OwnHosts} own
 */
export function refused(url, own) {
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return true;
  const host = url.hostname.replace(/\.+$/, "").toLowerCase();
  // `new URL` writes every IPv4 form (decimal, hex, octal, short) as dotted decimal, and IPv6 in brackets.
  if (host.startsWith("[") || /(^|\.)\d+$/.test(host)) return true;
  if (!host.includes(".") || PRIVATE_SUFFIXES.some((s) => under(host, s))) return true;
  return PLATFORM_SUFFIXES.some((s) => under(host, s)) || own.zones.some((z) => under(host, z));
}

/** The name a link has while it was given none: its host. @param {string} url */
export const hostName = (url) => new URL(url).hostname.replace(/^www\./, "");
