// The two entrypoints the platform's cache stands in front of (wrangler.public.jsonc `exports`): on a hit they do not run.
// Only the gateway (index.ts) calls them, with addresses it built itself, so a visitor never chooses a cache key.
//   Fresh  what is true now, the switch looked at first: a manifest or a page's HTML. Kept 25 seconds. The switch has no
//          call of its own, since each call here is billed as a request.
//   Bytes  the pictures and the PDF of one copy. Kept an hour, and asked for only when a fresh manifest names the copy.
// 25 and not 60: there are two tiers of cache, and the nearer one may start counting anew what it gets from the other.
// `must-revalidate`: what is past its time is never an answer, not even while the bucket fails.
import { WorkerEntrypoint } from "cloudflare:workers";
import {
  atControl,
  atItem,
  atPage,
  CONTROL_KEY,
  copyKey,
  decode,
  type ItemManifest,
  itemKey,
  type PageManifest,
  pageKey,
  slideText,
} from "../shared/public/manifest.ts";
import { type Place, renderItem, renderPage, type SlideText } from "../shared/public/render.ts";
import { sha256Hex } from "../worker/ids.ts";
import { readPiece } from "./bytes.ts";

/** Everything the public Worker has. No database, no secret, no other bucket (test/public/visit.test.ts). */
export interface PublicEnv {
  PUBLIC_PAGES: R2Bucket;
  /** Every request of a network. */
  RL_PUBLIC: RateLimit;
  /** What a network makes the bucket look up. */
  RL_PUBLIC_MISS: RateLimit;
  /** The count of opens: what was opened and nothing of the visitor (count.ts). Not there in local runs. */
  OPENS?: AnalyticsEngineDataset;
  /** The public address, no slash at the end. */
  PUBLIC_PAGES_ORIGIN: string;
  /** The app's address: its report form, terms and privacy page. */
  APP_ORIGIN: string;
  /**
   * How `ask` reads what is true now: "cache", through Fresh; anything else, from the bucket on every request. The one
   * place to change if the cache on a real account keeps something longer than it is told.
   */
  FRESH_FROM: string;
}

export interface Inner {
  Fresh: { fetch(request: Request): Promise<Response> };
  Bytes: { fetch(request: Request): Promise<Response> };
}

/** An inner address: the host is not part of the cache key and says nothing. */
export const inner = (path: string, headers: Record<string, string> = {}): Request =>
  new Request(`https://inner${path}`, { headers });

export const placeOf = (env: PublicEnv): Place => ({
  origin: env.PUBLIC_PAGES_ORIGIN,
  report: `${env.APP_ORIGIN}/report`,
  picture: (slug, copy, file) => `/i/${slug}/${copy}/${file}`,
  // The static files of dist-public/ (tools/build-assets.mjs), under the one path reserved for them.
  style: "/assets/visit.css",
  script: "/assets/visit.js",
});

const KEEP_FRESH = "public, max-age=25, must-revalidate";
const KEEP_BYTES = "public, max-age=3600";
const NETWORK = "x-network";
/** The page's id on an inner answer, for the count of opens. A visitor never gets it. */
export const PAGE_ID = "x-page-id";

const answer = (status: number, body: string | null = null, headers: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { "Cache-Control": KEEP_FRESH, ...headers } });
const tooMany = (): Response => answer(429, null, { "Cache-Control": "no-store" });
const page = async (html: string, more: Record<string, string> = {}): Promise<Response> =>
  answer(200, html, { ETag: `"${await sha256Hex(html)}"`, ...more });

const stored = async (env: PublicEnv, key: string): Promise<string | null> =>
  (await (await env.PUBLIC_PAGES.get(key))?.text()) ?? null;

/** The words of an item's pages when they are out. Not to be read is no reason to keep back the pictures. */
async function wordsOf(env: PublicEnv, item: ItemManifest): Promise<SlideText | null> {
  if (item.is !== "file" || !item.text) return null;
  try {
    const text = await stored(env, copyKey(item.slug, item.copy, "text.json"));
    return slideText.parse(JSON.parse(text ?? "null"));
  } catch (error) {
    console.error("slide text not read", error instanceof Error ? error.name : "unknown");
    return null;
  }
}

/** The page while files are shut. The app takes them out of the manifest too, but only at its next sweep. */
function linksOf(found: PageManifest): PageManifest {
  const items = found.items.filter((item) => item.kind === "link");
  // The folders that still lead to one.
  const parents = new Map(found.folders.map((folder) => [folder.id, folder.parent]));
  const used = new Set<string>();
  for (const { folder } of items) for (let at = folder; at && !used.has(at); at = parents.get(at) ?? null) used.add(at);
  return { ...found, picture: null, items, folders: found.folders.filter((folder) => used.has(folder.id)) };
}

/** Always from the bucket: HTML is never made from a manifest that was itself cached, so two lives do not add up. */
async function lookUp(env: PublicEnv, path: string): Promise<Response> {
  const [, what, which = ""] = path.split("/");
  const control = decode(atControl, await stored(env, CONTROL_KEY));
  if (control?.state === "busy") return answer(503);
  if (control?.state !== "on") return answer(404);
  const files = control.files === true;
  if (what === "page") {
    const found = decode(atPage, await stored(env, pageKey(which)));
    if (found?.is === "page")
      return page(renderPage(files ? found : linksOf(found), placeOf(env)), { [PAGE_ID]: found.id });
    // `pageKey` refuses what is no name, so the forward stays on this host.
    if (found?.is === "moved" && pageKey(found.to)) return answer(302, null, { Location: `/${found.to}` });
    return answer(404);
  }
  const text = await stored(env, itemKey(which));
  const found = decode(atItem, text);
  if (!found || found.is === "gone" || (!files && found.is !== "link")) return answer(404);
  return what === "open" ? page(renderItem(found, placeOf(env), await wordsOf(env, found))) : answer(200, text);
}

export class Fresh extends WorkerEntrypoint<PublicEnv> {
  override async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const network = request.headers.get(NETWORK) ?? "";
    // Runs only for what the cache does not have, so a hall that opens one page spends almost none of this.
    if (!(await this.env.RL_PUBLIC_MISS.limit({ key: network })).success) return tooMany();
    return lookUp(this.env, pathname);
  }
}

export class Bytes extends WorkerEntrypoint<PublicEnv> {
  override async fetch(request: Request): Promise<Response> {
    const found = await readPiece(this.env.PUBLIC_PAGES, new URL(request.url));
    if (!found) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
    found.headers.set("Cache-Control", KEEP_BYTES);
    return found;
  }
}

/** What is true now, at most a minute old. See `FRESH_FROM`. */
async function ask(env: PublicEnv, to: Inner, path: string, network: string): Promise<Response> {
  if (env.FRESH_FROM === "cache") return to.Fresh.fetch(inner(path, { [NETWORK]: network }));
  // Every request looks up here, so only what is not there counts.
  const found = await lookUp(env, path);
  const spent = found.status === 404 && !(await env.RL_PUBLIC_MISS.limit({ key: network })).success;
  return spent ? tooMany() : found;
}

export const askPage = (env: PublicEnv, to: Inner, name: string, network: string): Promise<Response> =>
  ask(env, to, `/page/${name}`, network);
export const askItem = (env: PublicEnv, to: Inner, slug: string, network: string): Promise<Response> =>
  ask(env, to, `/open/${slug}`, network);
/** The manifest that must name a copy before one byte of it is asked for; or the refusal. */
export async function askManifest(
  env: PublicEnv,
  to: Inner,
  slug: string,
  network: string,
): Promise<ItemManifest | Response> {
  const found = await ask(env, to, `/item/${slug}`, network);
  if (found.status !== 200) return found;
  const manifest = decode(atItem, await found.text());
  return manifest && manifest.is !== "gone" ? manifest : answer(404);
}
