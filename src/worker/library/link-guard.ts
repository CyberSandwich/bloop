// Where the add-time fetch may go (LINK-03, seam: library). A Worker cannot resolve a name before it connects, so the
// guard judges the address it is given: https on 443 only, no credentials, no IP literal of any kind, no private-use or
// own-zone name. Every redirect hop and every discovered image address passes it again (links.ts).

/** Hosts and zones that are bloop's own: a fetch of one is a request to ourselves. */
export interface OwnHosts {
  /** A host, and everything under it. */
  zones: readonly string[];
}

/** Names only a private network resolves, and the platform hosts a link must never reach through us. */
const PRIVATE_SUFFIXES = ["localhost", "local", "internal", "lan", "home.arpa"];
const PLATFORM_SUFFIXES = ["workers.dev", "r2.cloudflarestorage.com", "r2.dev"];

const under = (host: string, zone: string): boolean => host === zone || host.endsWith(`.${zone}`);
const hostOf = (origin: string | null | undefined): string | null => {
  try {
    return origin ? new URL(origin).hostname : null;
  } catch {
    return null;
  }
};

/**
 * What counts as own: the app and file hosts and their registrable zone (the last two labels, so `files.example.com`
 * and `www.example.com` are both inside `example.com`), and the R2 endpoint.
 */
export function ownHostsOf(origins: readonly (string | null | undefined)[]): OwnHosts {
  const zones = new Set<string>();
  for (const host of origins.map(hostOf)) {
    if (host) zones.add(host.split(".").slice(-2).join("."));
  }
  return { zones: [...zones] };
}

/** Whether `url` may not be fetched: not https on 443, a login in it, an IP literal, a private-network name, or ours. */
export function refused(url: URL, own: OwnHosts): boolean {
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return true;
  const host = url.hostname.replace(/\.+$/, "").toLowerCase();
  // `new URL` writes every IPv4 form (decimal, hex, octal, short) as dotted decimal, and IPv6 in brackets.
  if (host.startsWith("[") || /(^|\.)\d+$/.test(host)) return true;
  if (!host.includes(".") || PRIVATE_SUFFIXES.some((s) => under(host, s))) return true;
  return PLATFORM_SUFFIXES.some((s) => under(host, s)) || own.zones.some((z) => under(host, z));
}
