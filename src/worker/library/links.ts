// The add-time fetch of a link's title, icon and picture (LINK-03, seam: library). Server side only, so a member's
// browser never calls the site. A Worker cannot resolve names, so the defence is in what it will ask: every hop and
// every discovered address passes link-guard.js, a redirect is followed by hand, a body is read only to a cap, a
// picture must start with raster magic bytes (SVG, HTML and anything else is refused), and the whole run has a call
// count and a clock. oEmbed comes only from the fixed endpoints below, never from a page's own discovery links.
import { type OwnHosts, refused } from "../../../public/js/shared/link-guard.js";

export interface LinkDeps {
  fetch(url: string, init: RequestInit): Promise<Response>;
  own: OwnHosts;
}

export interface Image {
  bytes: Uint8Array;
  ext: "png" | "jpg" | "gif" | "webp" | "ico";
}

/** What a stored image is served as, by the extension its key carries. */
export const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
};

export interface Described {
  /** "Title - Site", or the title alone. */
  name: string | null;
  title: string | null;
  site: string | null;
  icon: Image | null;
  pic: Image | null;
}

const NONE: Described = { name: null, title: null, site: null, icon: null, pic: null };
const AGENT = "bloop-link-preview";
const MAX_HOPS = 5;
const MAX_CALLS = 8;
const TOTAL_MS = 5000;
const PAGE_BYTES = 64 * 1024;
const JSON_BYTES = 64 * 1024;
/** A stored picture or icon is at most this; assets count toward no quota, so this is their cap. */
const IMAGE_BYTES = 512 * 1024;
const TEXT_MAX = 300;

/** The sites whose own oEmbed answers title, author and picture: host, then the endpoint the address is appended to. */
const OEMBED: readonly (readonly [RegExp, string])[] = [
  [/(^|\.)youtube\.com$|^youtu\.be$/, "https://www.youtube.com/oembed?format=json&url="],
  [/(^|\.)vimeo\.com$/, "https://vimeo.com/api/oembed.json?url="],
  [/(^|\.)loom\.com$/, "https://www.loom.com/v1/oembed?url="],
  [/(^|\.)tiktok\.com$/, "https://www.tiktok.com/oembed?url="],
  [/^open\.spotify\.com$/, "https://open.spotify.com/oembed?url="],
  [/(^|\.)soundcloud\.com$/, "https://soundcloud.com/oembed?format=json&url="],
  [/(^|\.)ted\.com$/, "https://www.ted.com/services/v1/oembed.json?url="],
];

interface Run {
  deps: LinkDeps;
  signal: AbortSignal;
  calls: number;
}

interface Info {
  title: string;
  site: string | null;
  /** What follows the title in the name: an author, else the site. */
  by: string | null;
  picUrl: string | null;
  iconUrls: string[];
  base: URL;
}

/** One request, redirects followed by hand: each hop is judged afresh, and the call count is shared by the whole run. */
async function get(run: Run, start: string, accept: string): Promise<{ res: Response; url: URL } | null> {
  let url: URL;
  try {
    url = new URL(start);
  } catch {
    return null;
  }
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (refused(url, run.deps.own) || run.calls >= MAX_CALLS) return null;
    run.calls++;
    let res: Response;
    try {
      res = await run.deps.fetch(url.href, {
        redirect: "manual",
        signal: run.signal,
        headers: { Accept: accept, "User-Agent": AGENT },
      });
    } catch {
      return null;
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      const next = res.headers.get("location");
      try {
        if (!next) return null;
        url = new URL(next, url);
      } catch {
        return null;
      }
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    return { res, url };
  }
  return null;
}

/**
 * The body up to `cap` bytes, counted as decoded (a compressed body is read after the platform inflates it, so a bomb
 * stops at the cap). Past it, `refuse` answers null and `cut` keeps what fits (a page's head is early).
 */
async function readCapped(res: Response, cap: number, overflow: "refuse" | "cut"): Promise<Uint8Array | null> {
  if (overflow === "refuse" && Number(res.headers.get("content-length")) > cap) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const out = new Uint8Array(cap);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return out.slice(0, size);
      const room = cap - size;
      if (value.length > room) {
        await reader.cancel().catch(() => {});
        if (overflow === "refuse") return null;
        out.set(value.subarray(0, room), size);
        return out;
      }
      out.set(value, size);
      size += value.length;
    }
  } catch {
    return null;
  }
}

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0): boolean => sig.every((v, i) => b[at + i] === v);

/** The raster type the bytes themselves say they are, or null: a declared Content-Type is never believed. */
function imageOf(bytes: Uint8Array): Image | null {
  const ext = startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    ? "png"
    : startsWith(bytes, [0xff, 0xd8, 0xff])
      ? "jpg"
      : startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
        ? "gif"
        : startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
          ? "webp"
          : startsWith(bytes, [0, 0, 1, 0]) && (bytes[4] ?? 0) > 0
            ? "ico"
            : null;
  return ext && { bytes, ext };
}

async function fetchImage(run: Run, href: string | null): Promise<Image | null> {
  const got = href && (await get(run, href, "image/*"));
  const bytes = got && (await readCapped(got.res, IMAGE_BYTES, "refuse"));
  return bytes ? imageOf(bytes) : null;
}

async function getJson(run: Run, href: string): Promise<Record<string, unknown> | null> {
  const got = await get(run, href, "application/json");
  const bytes = got && (await readCapped(got.res, JSON_BYTES, "refuse"));
  if (!bytes) return null;
  try {
    const json: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof json === "object" && json !== null ? (json as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const text = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const words = v.replace(/\s+/g, " ").trim();
  return words === "" ? null : Array.from(words).slice(0, TEXT_MAX).join("");
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string): string =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) => {
    const code = dec ? Number(dec) : hex ? Number.parseInt(hex, 16) : null;
    if (code === null) return ENTITIES[String(name).toLowerCase()] ?? all;
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : all;
  });

const attributes = (tag: string): Map<string, string> => {
  const found = new Map<string, string>();
  for (const m of tag.matchAll(/([a-zA-Z:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/g)) {
    found.set((m[1] as string).toLowerCase(), decode(m[2] ?? m[3] ?? m[4] ?? ""));
  }
  return found;
};

const resolved = (href: string | undefined, base: URL): string | null => {
  try {
    return href ? new URL(href, base).href : null;
  } catch {
    return null;
  }
};

const host = (url: URL): string => url.hostname.replace(/^www\./, "");

/** The head's title, site name, picture and declared icons; the home-screen icon first, as it is sharp at tile size. */
function readPage(html: string, base: URL): Info | null {
  const meta = new Map<string, string>();
  for (const tag of html.match(/<meta\s[^>]*>/gi) ?? []) {
    const a = attributes(tag);
    const key = (a.get("property") ?? a.get("name") ?? "").toLowerCase();
    if (key && a.has("content") && !meta.has(key)) meta.set(key, a.get("content") as string);
  }
  const touch: string[] = [];
  const plain: string[] = [];
  for (const tag of html.match(/<link\s[^>]*>/gi) ?? []) {
    const a = attributes(tag);
    const rel = (a.get("rel") ?? "").toLowerCase().split(/\s+/);
    const href = resolved(a.get("href"), base);
    if (!href) continue;
    if (rel.includes("apple-touch-icon") || rel.includes("apple-touch-icon-precomposed")) touch.push(href);
    else if (rel.includes("icon")) plain.push(href);
  }
  const bare = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const title = text(meta.get("og:title")) ?? text(bare && decode(bare));
  if (!title) return null;
  const site = text(meta.get("og:site_name")) ?? host(base);
  return {
    title,
    site,
    by: site,
    picUrl: resolved(meta.get("og:image") ?? meta.get("twitter:image"), base),
    iconUrls: [...touch, ...plain],
    base,
  };
}

const youtubeId = (url: URL): string | null => {
  const h = url.hostname.replace(/^(www|m)\./, "");
  const id =
    h === "youtu.be"
      ? url.pathname.slice(1)
      : h === "youtube.com"
        ? (url.searchParams.get("v") ?? /^\/(?:shorts|embed|live)\/([\w-]+)/.exec(url.pathname)?.[1])
        : null;
  return id && /^[\w-]{11}$/.test(id) ? id : null;
};

/** Wikipedia and the oEmbed sites answer from a fixed endpoint; the address is only ever a parameter. */
async function fromProvider(run: Run, url: URL): Promise<Info | null> {
  const wiki = /^[a-z-]+\.wikipedia\.org$/.test(url.hostname) && /^\/wiki\/([^#?/]+)$/.exec(url.pathname);
  if (wiki) {
    const json = await getJson(run, `https://${url.hostname}/api/rest_v1/page/summary/${wiki[1]}`);
    const title = text(json?.title);
    const thumb = json?.thumbnail as { source?: unknown } | undefined;
    if (!title) return null;
    return { title, site: "Wikipedia", by: "Wikipedia", picUrl: text(thumb?.source), iconUrls: [], base: url };
  }
  const endpoint = OEMBED.find(([h]) => h.test(url.hostname))?.[1];
  if (!endpoint) return null;
  const json = await getJson(run, `${endpoint}${encodeURIComponent(url.href)}`);
  const title = text(json?.title);
  if (!title) return null;
  const site = text(json?.provider_name) ?? host(url);
  const yt = youtubeId(url);
  return {
    title,
    site,
    by: text(json?.author_name) ?? site,
    // A video's frame at a fixed address is 16:9; oEmbed's own picture is letterboxed.
    picUrl: yt ? `https://i.ytimg.com/vi/${yt}/mqdefault.jpg` : text(json?.thumbnail_url),
    iconUrls: yt ? ["https://www.youtube.com/img/favicon_144.png"] : [],
    base: url,
  };
}

async function fromPage(run: Run, url: URL): Promise<Info | null> {
  const got = await get(run, url.href, "text/html,application/xhtml+xml");
  const bytes = got && (await readCapped(got.res, PAGE_BYTES, "cut"));
  return bytes && got ? readPage(new TextDecoder().decode(bytes), got.url) : null;
}

const named = (title: string, by: string | null): string =>
  by && !title.toLowerCase().includes(by.toLowerCase()) ? `${title} - ${by}` : title;

/** Two icon addresses are tried at most: the declared ones, then the site's own fixed paths. */
const ICON_TRIES = 2;

/**
 * What a link's site says about it. Anything refused or failed is simply absent (a quiet failure): the link is kept,
 * named by its address, and nothing here throws.
 */
export async function describeLink(deps: LinkDeps, link: string): Promise<Described> {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return NONE;
  }
  if (refused(url, deps.own)) return NONE;
  const run: Run = { deps, signal: AbortSignal.timeout(TOTAL_MS), calls: 0 };
  const info = (await fromProvider(run, url)) ?? (await fromPage(run, url));
  if (!info)
    return { ...NONE, icon: await firstIcon(run, [`${url.origin}/apple-touch-icon.png`, `${url.origin}/favicon.ico`]) };
  const fixed = [`${info.base.origin}/apple-touch-icon.png`, `${info.base.origin}/favicon.ico`];
  const [icon, pic] = await Promise.all([firstIcon(run, [...info.iconUrls, ...fixed]), fetchImage(run, info.picUrl)]);
  return { name: named(info.title, info.by), title: info.title, site: info.site, icon, pic };
}

async function firstIcon(run: Run, hrefs: readonly string[]): Promise<Image | null> {
  for (const href of [...new Set(hrefs)].slice(0, ICON_TRIES)) {
    const found = await fetchImage(run, href);
    if (found) return found;
  }
  return null;
}
