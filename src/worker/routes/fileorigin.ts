// The file-origin host's routes (ADR 0018, seam: open path). `/fo/ping`: the app asks FILE_ORIGIN/fo/ping and falls back
// to minting links on PUBLIC_ORIGIN when it does not answer in time (FO-01). `/f/` (routes/open.ts) serves the original,
// `/b/<token>/<asset>` a converted item's bundle to the screen that holds its link, and `/p/<token>[/<asset>]` a library
// page's preview to the member whose session minted the token. None reads or sets a cookie (LIB-05): a bundle is
// authorized by the link's own token and the pairing's session, a preview by its token and the session it names. A
// preview's `original` is the file itself for every type, as a download (the page's Download, and the inline tier's
// picture, film or text); its `bundle` is the rendition, pages or a picture or film made from the file.
// Every answer runs the one serving predicate, so a trashed, foreign, unready or signed-out file is a bad token's 404.
// `/x/player` and `/x/<file>` are the animated view's public code (a sandboxed player document and its scripts); a deck
// plays only when `/b/<token>/deck` answers (animated.ts).

import { deckAsset, PLAYER_UNIT } from "../animated.ts";
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { withPlayerSources, withPolicy } from "../headers.ts";
import { fail, noContent } from "../http.ts";
import { bucketOf } from "../library/bucket.ts";
import { assetOf, guestBundle, storedBundle } from "../library/bundle.ts";
import { linkAssetKey } from "../library/link-store.ts";
import { IMAGE_TYPES } from "../library/links.ts";
import { type Claims, previewKeys, verifyPreview } from "../library/preview.ts";
import { libDbOf } from "../library/store.ts";
import { type Route, route } from "../router.ts";
import { LibraryFileSource } from "../seams/file-source/library.ts";
import { serveAsset, serveOriginal } from "../seams/open-path/bundle.ts";
import { limited, withConfig } from "./common.ts";
import { acceptLink } from "./open.ts";

/** The app's pages read these cross-origin (`fetch` of `slides.json` and the packs): its own origin only, no credentials. */
function forApp(response: Response, config: Config): Response {
  response.headers.set("Access-Control-Allow-Origin", config.origin);
  response.headers.set("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges");
  return response;
}

/** The one answer to every refusal here, a bad token's. */
const gone = () => fail("link_unknown");

async function serveBundle(request: Request, env: Env, config: Config, match: URLPatternResult): Promise<Response> {
  const accepted = await acceptLink(request, env, config, match.pathname.groups.token ?? "", true);
  if (!accepted.ok) return accepted.response;
  const { used } = accepted;
  const rel = match.pathname.groups.rel ?? "";
  // A guest's deck has its pages only; `deck` (animated.ts) is a library file's.
  if (used.file.source === "guest") {
    const stored = await guestBundle(env, used.file.ref);
    const asset = stored && rel !== "deck" ? assetOf(env, stored, rel) : null;
    return asset ? forApp(await serveAsset(request, asset), config) : gone();
  }
  // A viewer item is a library file read as the pairing's member while the pairing's session lives (the pin).
  if (used.file.source !== "library" || used.userId === null || used.phoneSession === null) return gone();
  const [fileId = "", version = ""] = used.file.ref.split(":");
  const pinned = { publicId: used.phoneSession, now: Date.now() };
  const stored = await storedBundle(env, used.userId, fileId, Number(version), pinned);
  // `deck` is no stored name: the animated predicate decides whether it exists, and with which bytes (animated.ts).
  const asset =
    stored && (rel === "deck" ? await deckAsset(env, config, used.userId, stored) : assetOf(env, stored, rel));
  return asset ? forApp(await serveAsset(request, asset), config) : gone();
}

/** What `/x/<name>` serves: the vendored unit's two scripts (a hashed folder, so immutable) and the frame's own script. */
const IMMUTABLE = "public, max-age=31536000, immutable";
const PLAYER_FILES = new Map([
  [`${PLAYER_UNIT}.js`, { path: `/js/vendor/${PLAYER_UNIT}/pptx2html.js`, cache: IMMUTABLE }],
  [`${PLAYER_UNIT}.player.js`, { path: `/js/vendor/${PLAYER_UNIT}/player.js`, cache: IMMUTABLE }],
  ["frame.js", { path: "/js/player/frame.js", cache: "no-cache" }],
]);

/**
 * A static file of the animated view's player, on the file origin only (ANIM-01): the asset layer's own answer, passed
 * on as it is (`Content-Encoding` and validators included), or null. The static `/js/*` answer carries CORP
 * same-origin, which an opaque-origin frame cannot load, so these go through the Worker.
 */
async function playerFile(request: Request, env: Env, config: Config, path: string): Promise<Response | null> {
  if (new URL(request.url).origin !== config.library.fileOrigin) return null;
  const headers = new Headers(request.headers);
  headers.delete("Range");
  const found = await env.ASSETS.fetch(new Request(new URL(path, request.url), { method: request.method, headers }));
  return found.status === 200 || found.status === 304 ? new Response(found.body, found) : null;
}

const unknown = () => withPolicy(fail("not_found"), "api");

async function servePlayerPage(request: Request, env: Env, config: Config): Promise<Response> {
  const page = await playerFile(request, env, config, "/x/player");
  return page
    ? withPlayerSources(page, { ancestor: config.origin, scripts: `${config.library.fileOrigin}/x/` })
    : unknown();
}

async function servePlayerAsset(request: Request, env: Env, config: Config, name: string): Promise<Response> {
  const file = PLAYER_FILES.get(name);
  const out = file && (await playerFile(request, env, config, file.path));
  if (!file || !out) return unknown();
  out.headers.set("Cache-Control", file.cache);
  return withPolicy(out, "file-player-asset");
}

/** RFC 6266: an ASCII fallback and the UTF-8 name, so a navigation to the original saves it under its own name. */
export function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const utf8 = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/**
 * A link's icon or picture: stored raster bytes under the owner's prefix, served only to the minting session while the
 * link is live (LINK-04). The type comes from the stored key's extension, which the fetch set from the bytes' magic.
 */
async function serveLinkAsset(
  request: Request,
  env: Env,
  config: Config,
  claims: Claims,
  rel: string | undefined,
): Promise<Response> {
  if (rel !== "icon" && rel !== "pic") return gone();
  const key = await linkAssetKey(libDbOf(env.DB), claims.f, rel, { publicId: claims.s, now: Date.now() });
  const type = key && IMAGE_TYPES[key.slice(key.lastIndexOf(".") + 1)];
  const object = key && type ? await bucketOf(env.LIBRARY).get(key) : null;
  if (!object || !type) return gone();
  const answer = new Response(request.method === "HEAD" ? null : object.body, {
    headers: { "Content-Type": type, "Content-Length": String(object.size) },
  });
  return withPolicy(forApp(answer, config), "file-bundle");
}

async function servePreview(request: Request, env: Env, config: Config, match: URLPatternResult): Promise<Response> {
  // Its own binding: colleagues scrolling their libraries never spend what a room behind the same address reads on `/f/`.
  const tooMany = await limited(env, "RL_PREVIEW", request, config);
  if (tooMany) return tooMany;
  // With a file origin configured, previews are its alone: the app's own origin never serves a member's file (LIB-05).
  const { fileOrigin } = config.library;
  if (fileOrigin !== null && new URL(request.url).origin !== fileOrigin) return gone();
  const claims = await verifyPreview(previewKeys(config.secrets), match.pathname.groups.token ?? "", Date.now());
  if (!claims) return gone();
  const db = libDbOf(env.DB);
  if (claims.a === "link") return serveLinkAsset(request, env, config, claims, match.pathname.groups.rel);
  // The owner is the row's, never the token's; the predicate then pins the version and the minting session (LIB-04).
  const owner = await db
    .prepare("SELECT user_id FROM library_file WHERE id = ?")
    .bind(claims.f)
    .first<{ user_id: string }>();
  if (!owner) return gone();
  const pinned = { publicId: claims.s, now: Date.now() };
  const { rel } = match.pathname.groups;
  if (claims.a === "bundle") {
    const stored = await storedBundle(env, owner.user_id, claims.f, claims.v, pinned);
    const asset = stored && rel !== undefined ? assetOf(env, stored, rel) : null;
    return asset ? forApp(await serveAsset(request, asset), config) : gone();
  }
  if (rel !== undefined) return gone();
  const source = new LibraryFileSource({ DB: db, LIBRARY: bucketOf(env.LIBRARY) });
  const found = await source.resolve(
    {
      mode: "live",
      userId: owner.user_id,
      folderId: null,
      pinned,
      accessToken: async () => ({ ok: false, error: "auth_required" }),
    },
    `${claims.f}:${claims.v}`,
  );
  if (!found.ok) return gone();
  const response = forApp(await serveOriginal(request, found.file), config);
  if (!response.ok) return response;
  response.headers.set("Content-Disposition", attachment(found.file.name));
  return withPolicy(response, "file-original");
}

export const fileOriginRoutes: readonly Route[] = [
  route(
    ["GET", "HEAD"],
    "/fo/ping",
    "file-origin",
    withConfig((request, _env, config) =>
      // Only the file host answers; on PUBLIC_ORIGIN the path is as unknown as any other.
      new URL(request.url).origin === config.library.fileOrigin
        ? noContent({ "Access-Control-Allow-Origin": config.origin, Vary: "Origin" })
        : withPolicy(fail("not_found"), "api"),
    ),
  ),
  route(["GET", "HEAD"], "/x/player", "file-player", withConfig(servePlayerPage)),
  route(["GET", "HEAD"], "/x/:file", "file-player-asset", (request, env, match, ctx) =>
    withConfig((req, e, config) => servePlayerAsset(req, e, config, match.pathname.groups.file ?? ""))(
      request,
      env,
      match,
      ctx,
    ),
  ),
  route(["GET", "HEAD"], "/b/:token/:rel*", "api", (request, env, match, ctx) =>
    withConfig((req, e, config) => serveBundle(req, e, config, match))(request, env, match, ctx),
  ),
  route(["GET", "HEAD"], "/p/:token/:rel*", "api", (request, env, match, ctx) =>
    withConfig((req, e, config) => servePreview(req, e, config, match))(request, env, match, ctx),
  ),
];
