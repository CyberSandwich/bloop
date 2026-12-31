// A link item's address as it is stored (tracking removed, wrappers unwrapped), and the player a video link opens in
// (library/columns.js linkAddress is what a row shows). Pure, so the page and the Worker's add-time fetch clean one way.

/**
 * @typedef {{id: string, name: string, url: string, title?: string, site?: string, folderId?: string | undefined,
 *   icon?: string, pic?: string, createdAt: number, updatedAt: number, trashedAt?: number, purgeAfter?: number,
 *   public?: true}} WireLink
 *   a link as the tree answers it (routes/library-links.ts LinkWire): `icon` and `pic` are tokened urls
 */

// Global names are tracking on every site (ClearURLs and AdGuard lists).
const TRACKING =
  /^(utm_\w+|fbclid|gclid|dclid|gbraid|wbraid|msclkid|twclid|yclid|srsltid|mc_[ce]id|igshid|igsh|_gl|_hsenc|_hsmi|__hs(tc|sc|fp)|mkt_tok|ref_src)$/i;

// Short names that carry content elsewhere (s, t, si, ref) are stripped only on the hosts that use them for tracking.
// YouTube's v, t and list and Amazon's th and psc always stay.
/** @type {[host: RegExp, name: RegExp][]} */
const SITE_TRACKING = [
  [/(^|\.)youtube\.com$|^youtu\.be$/, /^(si|feature|pp)$/],
  [/^open\.spotify\.com$/, /^si$/],
  [/(^|\.)(x|twitter)\.com$/, /^([st]|ref_url)$/],
  [/(^|\.)facebook\.com$/, /^(mibextid|__tn__|eid|rdid|sfnsn|comment_tracking)$/],
  [/(^|\.)linkedin\.com$/, /^(trk|trackingId|refId)$/],
  [/(^|\.)tiktok\.com$/, /^(_[rtd]|u_code|preview_pb|share_\w+|social_share_type|source|timestamp|user_id)$/],
  [/(^|\.)reddit\.com$/, /^(share_id|rdt|ref_source|ref_campaign|correlation_id)$/],
  [/^(docs|drive)\.google\.com$/, /^usp$/],
  [/(^|\.)medium\.com$/, /^source$/],
  [/(^|\.)amazon\.[a-z.]+$/, /^(ref|qid|sr|crid|sprefix|linkCode|tag|ascsubtag|p[df]_rd_\w+)$/],
];

// A redirect wrapper holds the real link in one parameter: [host, parameter, path?].
/** @type {[host: RegExp, param: string, path?: RegExp][]} */
const WRAPPERS = [
  [/\.safelinks\.protection\.outlook\.com$/, "url"],
  [/^(www\.)?google\.[a-z.]+$/, "q", /^\/url$/],
  [/^l\.(facebook|instagram)\.com$/, "u"],
];
const MAX_HOPS = 3;

/** The real link inside redirect wrappers, with no request. @param {URL} start */
function unwrap(start) {
  let u = start;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const wrapper = WRAPPERS.find(([host, , path]) => host.test(u.hostname) && (!path || path.test(u.pathname)));
    const inner =
      wrapper && (u.searchParams.get(wrapper[1]) ?? (wrapper[1] === "q" ? u.searchParams.get("url") : null));
    if (!inner || !/^https?:\/\//i.test(inner)) return u;
    try {
      u = new URL(inner);
    } catch {
      return u;
    }
  }
  return u;
}

/**
 * The link to store for what a person typed or pasted: https or http only, no credentials, a dotted host where no scheme was typed; unwrapped,
 * its tracking parameters removed (the fragment stays), an Amazon product trimmed to /dp/ASIN. A bare address
 * ("saputra.co.uk") is read as https.
 * @param {string} text
 * @returns {string | null} null when it is no link
 */
export function cleanLink(text) {
  const typed = text.trim();
  const whole = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed);
  /** @type {URL} */
  let u;
  try {
    u = unwrap(new URL(whole ? typed : `https://${typed}`));
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
  // A bare word is no address; written out whole, a name without a dot is one (localhost, a school's own http://moodle).
  if (!whole && !u.hostname.includes(".")) return null;
  const site = SITE_TRACKING.filter(([host]) => host.test(u.hostname)).map(([, name]) => name);
  for (const name of [...u.searchParams.keys()]) {
    if (TRACKING.test(name) || site.some((re) => re.test(name))) u.searchParams.delete(name);
  }
  const asin = /(^|\.)amazon\./.test(u.hostname) && /\/(?:dp|gp\/product)\/([A-Z0-9]{10})/.exec(u.pathname);
  if (asin) u.pathname = `/dp/${asin[1]}`;
  return u.href;
}

/** A YouTube video's id (watch, youtu.be, shorts, embed, live), else null. @param {URL} u */
function youtubeId(u) {
  const host = u.hostname.replace(/^(www|m)\./, "");
  const id =
    host === "youtu.be"
      ? u.pathname.slice(1)
      : host === "youtube.com"
        ? (u.searchParams.get("v") ?? /^\/(?:shorts|embed|live)\/([\w-]+)/.exec(u.pathname)?.[1])
        : null;
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

// A video site's player: [host, id in the path, player]. Vimeo with Do Not Track.
/** @type {[host: RegExp, id: RegExp, player: (id: string) => string][]} */
const PLAYERS = [
  [/(^|\.)vimeo\.com$/, /^\/(\d+)/, (id) => `https://player.vimeo.com/video/${id}?autoplay=1&dnt=1`],
  [/(^|\.)loom\.com$/, /^\/share\/(\w+)/, (id) => `https://www.loom.com/embed/${id}?autoplay=1`],
  [/(^|\.)ted\.com$/, /^\/talks\/([\w-]+)/, (id) => `https://embed.ted.com/talks/${id}`],
];

/**
 * The address of the player that plays a stored link, or null: https only, a host that is the site or a subdomain of it
 * (never one that merely ends in its name), and the video's id, the only part of the link that reaches the player's address.
 * @param {string} link
 * @returns {string | null}
 */
export function playerOf(link) {
  /** @type {URL} */
  let u;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  const yt = youtubeId(u);
  if (yt) return `https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&rel=0`;
  const hit = PLAYERS.find(([host]) => host.test(u.hostname));
  const id = hit?.[1].exec(u.pathname)?.[1];
  return hit && id ? hit[2](id) : null;
}

/**
 * Whether an item of a session is a link the big screen shows in its site's player (LINK-01), at the address `playerOf` builds.
 * @param {{kind: string, url?: string | undefined} | null | undefined} item
 */
export const inPlayer = (item) => item?.kind === "link" && playerOf(item.url ?? "") !== null;

/** Whether a link's player takes play, sound and a place from the page around it: all but TED's, which has its own buttons alone. @param {string} link */
export const steeredLink = (link) => !(playerOf(link) ?? "https://embed.ted.com/").startsWith("https://embed.ted.com/");
