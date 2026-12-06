// A link item's address: what is stored (tracking removed, wrappers unwrapped) and what is shown (no scheme, no www.,
// no fragment, no secret). Pure, so the page and the Worker's add-time fetch clean one way.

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

// Parameters that grant access (Zoom pwd, SharePoint and OneDrive e, Drive resourcekey, tokens, signatures): kept in
// the stored link, never shown, since the library can be on a projector.
const SECRET = /^(pwd|passcode|password|e|resourcekey|token|key|sig|signature|code)$/i;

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
 * The link to store for what a person typed or pasted: https or http only, no credentials, a dotted host; unwrapped,
 * its tracking parameters removed (the fragment stays), an Amazon product trimmed to /dp/ASIN. A bare address
 * ("saputra.co.uk") is read as https.
 * @param {string} text
 * @returns {string | null} null when it is no link
 */
export function cleanLink(text) {
  const typed = text.trim();
  /** @type {URL} */
  let u;
  try {
    u = unwrap(new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`));
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || !u.hostname.includes(".")) return null;
  const site = SITE_TRACKING.filter(([host]) => host.test(u.hostname)).map(([, name]) => name);
  for (const name of [...u.searchParams.keys()]) {
    if (TRACKING.test(name) || site.some((re) => re.test(name))) u.searchParams.delete(name);
  }
  const asin = /(^|\.)amazon\./.test(u.hostname) && /\/(?:dp|gp\/product)\/([A-Z0-9]{10})/.exec(u.pathname);
  if (asin) u.pathname = `/dp/${asin[1]}`;
  return u.href;
}

/**
 * A stored link as it is shown: no scheme, no "www.", no fragment, no trailing slash on the path, secrets out of the
 * query; the query stays since it can name the page.
 * @param {string} link a stored link
 */
export function linkAddress(link) {
  const u = new URL(link);
  let path = u.pathname.replace(/\/$/, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // a path that is not valid UTF-8 shows as stored
  }
  for (const name of [...u.searchParams.keys()]) if (SECRET.test(name)) u.searchParams.delete(name);
  return `${u.hostname.replace(/^www\./, "")}${path}${u.search}`;
}
