// The public pages' own Worker, apart from the app: every request of a visitor passes this gateway, which is never cached.
// In order: the form of the address, the network's limit, then the switch and a manifest at most a minute old, and
// only then bytes. So one write to the bucket takes an item down, whatever the cache still holds (cached.ts).
// It logs no address and no visitor, sets no cookie, and passes on nothing of a request but the network and a range.
import { type FileManifest, RANDOM_ID } from "../shared/public/manifest.ts";
import { nameOf, nameRefusal } from "../shared/public/names.ts";
import { type Notice, renderNotice } from "../shared/public/render.ts";
import { network } from "../worker/net.ts";
import { pathOf, pieceOf } from "./bytes.ts";
import { askItem, askManifest, askPage, type Inner, inner, PAGE_ID, type PublicEnv, placeOf } from "./cached.ts";
import { opened } from "./count.ts";
import { answerHeaders } from "./headers.ts";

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

function html(request: Request, env: PublicEnv, found: Response): Response {
  if (found.status === 429) return notice(env, "limit", 429);
  if (found.status === 503) return notice(env, "busy", 503);
  const to = found.headers.get("Location");
  if (found.status === 302 && to)
    return new Response(null, { status: 302, headers: answerHeaders("page", { Location: to }) });
  if (found.status !== 200) return missing(env);
  const etag = found.headers.get("ETag") ?? "";
  const headers = answerHeaders("page", { ETag: etag });
  const shown = has(request, etag)
    ? new Response(null, { status: 304, headers })
    : new Response(found.body, { headers });
  count(request, env, shown.status, found.headers.get(PAGE_ID));
  return shown;
}

/** One range as it is written in RFC 9110; the cache cuts it from the whole file. Anything else gets the whole file. */
function rangeOf(request: Request, etag: string): Record<string, string> {
  const range = request.headers.get("Range") ?? "";
  const only = request.headers.get("If-Range");
  return /^bytes=(?:\d{1,12}-\d{0,12}|-\d{1,12})$/.test(range) && (only === null || only === etag)
    ? { Range: range }
    : {};
}

async function bytes(request: Request, env: PublicEnv, to: Inner, manifest: FileManifest, part: string) {
  const piece = pieceOf(manifest, part);
  if (!piece) return missing(env);
  // As in render.ts: what is shared by its link alone is never listed, whatever `search` says.
  const listed = manifest.search && manifest.page !== null;
  // A copy never changes: another one has another address.
  const etag = `"${manifest.copy}"`;
  const more: Record<string, string> = { ETag: etag, ...(listed ? {} : { "X-Robots-Tag": "noindex" }) };
  const kind = piece.file === "doc.pdf" ? "pdf" : "picture";
  if (has(request, etag)) return new Response(null, { status: 304, headers: answerHeaders(kind, more) });
  const found = await to.Bytes.fetch(inner(pathOf(manifest.slug, manifest.copy, piece), rangeOf(request, etag)));
  if (![200, 206, 416].includes(found.status)) return missing(env);
  for (const name of ["Content-Type", "Content-Length", "Content-Range"]) {
    const value = found.headers.get(name);
    if (value !== null) more[name] = value;
  }
  return new Response(found.body, { status: found.status, headers: answerHeaders(kind, more) });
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
  if (!(item ? file || copy === "" : slug === "" && nameRefusal(name) !== "form")) return missing(env);

  const from = network(request.headers.get("CF-Connecting-IP") ?? "local");
  if (!(await env.RL_PUBLIC.limit({ key: from })).success) return notice(env, "limit", 429);
  if (!item) return html(request, env, await askPage(env, to, name, from));
  if (!file) return html(request, env, await askItem(env, to, slug, from));
  const manifest = await askManifest(env, to, slug, from);
  if (manifest instanceof Response) return html(request, env, manifest);
  if (manifest.is !== "file" || manifest.slug !== slug || manifest.copy !== copy) return missing(env);
  return bytes(request, env, to, manifest, rest.join("/"));
}

async function visit(request: Request, env: PublicEnv, to: Inner): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405, headers: answerHeaders("page", { Allow: "GET, HEAD" }) });
  let found: Response;
  try {
    found = await answer(request, env, to);
  } catch (error) {
    // The bucket or the cache failed: nothing is shown that was not just found to be public.
    console.error("public answer failed", error instanceof Error ? error.message : "unknown");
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
