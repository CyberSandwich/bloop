// The public pages' own Worker, apart from the app: every request of a visitor passes this gateway, which is never cached.
// In order: the form of the address, the network's limit, then the switch and a manifest at most a minute old, and
// only then bytes. So one write to the bucket takes an item down, whatever the cache still holds (cached.ts).
// It logs no address and no visitor, sets no cookie, and passes on nothing of a request but the network and a range.
import { type FileManifest, RANDOM_ID } from "../shared/public/manifest.ts";
import { nameOf, nameRefusal } from "../shared/public/names.ts";
import { type Notice, renderNotice } from "../shared/public/render.ts";
import { errorName } from "../worker/cron.ts";
import { network } from "../worker/net.ts";
import { type ByteRange, parseRange } from "../worker/seams/open-path/range.ts";
import { pathOf, pieceOf, readPart, slidesOf } from "./bytes.ts";
import { askItem, askManifest, askPage, type Inner, inner, PAGE_ID, type PublicEnv, placeOf } from "./cached.ts";
import { opened } from "./count.ts";
import { answerHeaders, pageHeaders } from "./headers.ts";

export { Bytes, Fresh } from "./cached.ts";

const ROBOTS = "User-agent: *\nDisallow:\n";
/** When to come back; a limit counts by the minute. */
const RETRY_SECONDS = { busy: "120", limit: "60" };

function notice(env: PublicEnv, which: Notice, status: 404 | 429 | 503): Response {
  const headers = answerHeaders("page", which === "missing" ? {} : { "Retry-After": RETRY_SECONDS[which] });
  return new Response(renderNotice(which, placeOf(env)), { status, headers });
}
const missing = (env: PublicEnv): Response => notice(env, "missing", 404);

/** Whether the browser has it already. Compression on the way makes an ETag weak, so `W/` counts for nothing. */
const has = (request: Request, etag: string): boolean =>
  (request.headers.get("If-None-Match") ?? "").split(",").some((one) => one.trim().replace(/^W\//, "") === etag);

/** Adds an opened page or item to the count. A count that fails costs the visitor nothing. */
function count(request: Request, env: PublicEnv, status: number, pageId: string | null): void {
  try {
    const point = opened(request, status, pageId);
    if (point) env.OPENS?.writeDataPoint(point);
  } catch (error) {
    console.error("open not counted", error instanceof Error ? error.name : "unknown");
  }
}

async function html(request: Request, env: PublicEnv, found: Response): Promise<Response> {
  if (found.status === 429) return notice(env, "limit", 429);
  if (found.status === 503) return notice(env, "busy", 503);
  const to = found.headers.get("Location");
  if (found.status === 302 && to)
    return new Response(null, { status: 302, headers: answerHeaders("page", { Location: to }) });
  if (found.status !== 200) return missing(env);
  // Set by the app's forward alone, on a request that had a session cookie: the page then offers Save to Library. A
  // visitor's own request to this Worker's address can claim it and gets a link to the app's log-in, nothing else.
  const member = request.headers.get("X-Bloop-Member") === "1";
  const stored = found.headers.get("ETag") ?? "";
  const etag = member ? stored.replace(/"$/, '-m"') : stored;
  const headers = pageHeaders(env.PUBLIC_PAGES_ORIGIN, { ETag: etag });
  let shown: Response;
  if (has(request, etag)) {
    await found.body?.cancel();
    shown = new Response(null, { status: 304, headers });
  } else {
    const body = member ? (await found.text()).replace(HTML_TAG, "$& data-member") : found.body;
    shown = new Response(body, { headers });
  }
  count(request, env, shown.status, found.headers.get(PAGE_ID));
  return shown;
}

/** The one the renderer writes first: a member's words never stand before it. */
const HTML_TAG = /<html\b/;

/** A file's manifest for the viewer's script, or the list its page reader starts with. Never listed by a search engine. */
function json(request: Request, body: string, etag: string): Response {
  const headers = answerHeaders("data", { ETag: etag, "X-Robots-Tag": "noindex" });
  return has(request, etag) ? new Response(null, { status: 304, headers }) : new Response(body, { headers });
}

/** An attachment under the item's own name, for what Download saves. @param ending the stored file's */
const saveAs = (title: string, ending: string): string =>
  `attachment; filename*=UTF-8''${encodeURIComponent(`${title}.${ending}`).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

/** The part of a file of `size` bytes the reader asks for; null for the whole: a HEAD, or a reader that holds another copy. */
function rangeOf(request: Request, etag: string, size: number): ByteRange | "unsatisfiable" | null {
  const only = request.headers.get("If-Range");
  if (request.method !== "GET" || (only !== null && only !== etag)) return null;
  return parseRange(request.headers.get("Range") ?? "", size);
}

async function bytes(
  request: Request,
  env: PublicEnv,
  to: Inner,
  manifest: FileManifest,
  part: string,
  from: string,
): Promise<Response> {
  // A copy never changes: another one has another address.
  const etag = `"${manifest.copy}"`;
  if (part === "slides.json") return json(request, slidesOf(manifest), etag);
  const asked = request.headers.get("Range") ?? "";
  const piece = pieceOf(manifest, part, asked);
  if (!piece) return missing(env);
  // As in render.ts: what is shared by its link alone is never listed, whatever `search` says.
  const listed = manifest.search && manifest.page !== null;
  const more: Record<string, string> = { ETag: etag, ...(listed ? {} : { "X-Robots-Tag": "noindex" }) };
  const kind = piece.file === "doc.pdf" ? "pdf" : "picture";
  if (kind === "pdf") more["Content-Disposition"] = saveAs(manifest.title, "pdf");
  if (part.startsWith("image-")) more["Content-Disposition"] = saveAs(manifest.title, "jpg");
  if (has(request, etag)) return new Response(null, { status: 304, headers: answerHeaders(kind, more) });
  const size = kind === "pdf" ? manifest.pdfBytes : null;
  const range = size === null ? null : rangeOf(request, etag, size);
  if (range === "unsatisfiable")
    return new Response(null, {
      status: 416,
      headers: answerHeaders(kind, { ...more, "Content-Range": `bytes */${size}` }),
    });
  // No cache answers for a part, so each one counts as a look-up.
  if (range && !(await env.RL_PUBLIC_MISS.limit({ key: from })).success) return notice(env, "limit", 429);
  const found =
    range && size !== null
      ? await readPart(env.PUBLIC_PAGES, manifest, size, range)
      : await to.Bytes.fetch(inner(pathOf(manifest.slug, manifest.copy, piece)));
  if (!found?.ok) return missing(env);
  for (const name of ["Content-Type", "Content-Length", "Content-Range"]) {
    const value = found.headers.get(name);
    if (value !== null) more[name] = value;
  }
  // A pack's page comes from the cache whole and is told as the part it is; its pack's size is not said.
  const isPart = piece.span !== null && part.startsWith("s/");
  if (isPart) more["Content-Range"] = `${asked.replace("=", " ")}/*`;
  return new Response(found.body, { status: isPart ? 206 : found.status, headers: answerHeaders(kind, more) });
}

async function answer(request: Request, env: PublicEnv, to: Inner): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/robots.txt")
    return new Response(ROBOTS, { headers: answerHeaders("page", { "Content-Type": "text/plain; charset=utf-8" }) });

  // An empty part would hide what follows it, and leave a stranger's words in an address that works.
  if (pathname.includes("//")) return missing(env);
  const [, first = "", slug = "", copy = "", ...rest] = pathname.replace(/\/$/, "").split("/");
  const name = nameOf(first);
  const item = first === "i" && RANDOM_ID.test(slug);
  const file = item && RANDOM_ID.test(copy) && rest.length > 0;
  const data = item && copy === "data.json" && rest.length === 0;
  if (!(item ? file || data || copy === "" : slug === "" && nameRefusal(name) !== "form")) return missing(env);

  const from = network(request.headers.get("CF-Connecting-IP") ?? "local");
  if (!(await env.RL_PUBLIC.limit({ key: from })).success) return notice(env, "limit", 429);
  if (!item) return html(request, env, await askPage(env, to, name, from));
  if (!file && !data) return html(request, env, await askItem(env, to, slug, from));
  const manifest = await askManifest(env, to, slug, from);
  if (manifest instanceof Response) return html(request, env, manifest);
  if (data) {
    if (manifest.is !== "file" || manifest.slug !== slug) return missing(env);
    const { v: _, w, ...published } = manifest;
    return json(request, JSON.stringify(published), `"${w}"`);
  }
  if (manifest.is !== "file" || manifest.slug !== slug || manifest.copy !== copy) return missing(env);
  return bytes(request, env, to, manifest, rest.join("/"), from);
}

async function visit(request: Request, env: PublicEnv, to: Inner): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405, headers: answerHeaders("page", { Allow: "GET, HEAD" }) });
  let found: Response;
  try {
    found = await answer(request, env, to);
  } catch (error) {
    // The bucket or the cache failed: nothing is shown that was not just found to be public.
    console.error("public answer failed", errorName(error));
    found = notice(env, "busy", 503);
  }
  if (request.method === "GET") return found;
  await found.body?.cancel();
  return new Response(null, found);
}

export default {
  /** `ctx.exports` is the entrypoints of cached.ts behind their cache. */
  fetch: (request: Request, env: PublicEnv, ctx: ExecutionContext): Promise<Response> =>
    visit(request, env, ctx.exports as unknown as Inner),
};
