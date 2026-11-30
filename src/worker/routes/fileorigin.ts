// The file-origin host's routes (ADR 0018, seam: open path). `/fo/ping`: the app asks FILE_ORIGIN/fo/ping and falls back
// to minting links on PUBLIC_ORIGIN when it does not answer in time (FO-01). `/f/` (routes/open.ts) serves the original,
// `/b/<token>/<asset>` a converted item's bundle to the screen that holds its link, and `/p/<token>[/<asset>]` a library
// page's preview to the member whose session minted the token. None reads or sets a cookie (LIB-05): a bundle is
// authorized by the link's own token and the pairing's session, a preview by its token and the session it names.
// Every answer runs the one serving predicate, so a trashed, foreign, unready or signed-out file is a bad token's 404.
import type { FileType } from "../../shared/protocol.ts";
import { dbOf } from "../auth/db.ts";
import type { Config } from "../config.ts";
import { bundleAllowlist, outputKey, prefixOf } from "../convert/keys.ts";
import { type Outputs, outputsSchema, readRun } from "../convert/results.ts";
import type { Env } from "../env.ts";
import { withPolicy } from "../headers.ts";
import { fail } from "../http.ts";
import { bucketOf } from "../library/bucket.ts";
import { previewKeys, verifyPreview } from "../library/preview.ts";
import { libDbOf, type Pinned, servable } from "../library/store.ts";
import { type Route, route } from "../router.ts";
import { LibraryFileSource } from "../seams/file-source/library.ts";
import { type Asset, serveAsset, serveOriginal } from "../seams/open-path/bundle.ts";
import { limited, withConfig } from "./common.ts";
import { acceptLink } from "./open.ts";

/** A library version that may be served now: the prefix its outputs sit under, and what its conversion stored. */
interface Stored {
  prefix: string;
  outputs: Outputs;
}

/** The owner is the caller's (a link's pairing, a token's row), never a request's: the predicate scopes to it. */
async function storedBundle(
  env: Env,
  userId: string,
  fileId: string,
  version: number,
  pinned: Pinned,
): Promise<Stored | null> {
  const row = (await servable(libDbOf(env.DB), userId, [{ id: fileId, version }], pinned)).get(fileId);
  if (!row) return null;
  const run = await readRun(dbOf(env.DB), fileId, version, "library");
  if (run?.status !== "done" || run.outputs === null) return null;
  const outputs = outputsSchema.safeParse(JSON.parse(run.outputs));
  return outputs.success ? { prefix: prefixOf(row.r2Key), outputs: outputs.data } : null;
}

/** The asset `rel` of a stored bundle, or null when the item has no such asset: the allowlist is the stored set minus the notes. */
function assetOf(env: Env, stored: Stored, rel: string): Asset | null {
  const size = bundleAllowlist(stored.outputs).includes(rel)
    ? stored.outputs.files.find((f) => f.path === rel)?.size
    : undefined;
  if (size === undefined) return null;
  const [bucket, key] = [bucketOf(env.LIBRARY), outputKey(stored.prefix, rel)];
  return {
    rel,
    size,
    async body(range) {
      const object = await bucket.get(key, range ? { range } : undefined);
      // The stored size is the checked one: an object of another size is gone or half written.
      if (!object || object.size !== size) return { ok: false, error: "file_not_found" };
      return { ok: true, stream: object.body, length: range ? range.length : size };
    },
  };
}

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
  // A viewer item is a library file read as the pairing's member while the pairing's session lives (the pin).
  if (used.file.source !== "library" || used.userId === null || used.phoneSession === null) return gone();
  const [fileId = "", version = ""] = used.file.ref.split(":");
  const pinned = { publicId: used.phoneSession, now: Date.now() };
  const stored = await storedBundle(env, used.userId, fileId, Number(version), pinned);
  const asset = stored && assetOf(env, stored, match.pathname.groups.rel ?? "");
  return asset ? forApp(await serveAsset(request, asset), config) : gone();
}

/** The types a preview of an original shows: a photo or a film. */
const SHOWN_ORIGINALS: ReadonlySet<FileType> = new Set(["jpg", "png", "mp4", "mov"]);

async function servePreview(request: Request, env: Env, config: Config, match: URLPatternResult): Promise<Response> {
  const tooMany = await limited(env, "RL_FETCH", request, config);
  if (tooMany) return tooMany;
  // With a file origin configured, previews are its alone: the app's own origin never serves a member's file (LIB-05).
  const { fileOrigin } = config.library;
  if (fileOrigin !== null && new URL(request.url).origin !== fileOrigin) return gone();
  const claims = await verifyPreview(previewKeys(config.secrets), match.pathname.groups.token ?? "", Date.now());
  if (!claims) return gone();
  const db = libDbOf(env.DB);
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
  return found.ok && SHOWN_ORIGINALS.has(found.file.type)
    ? forApp(await serveOriginal(request, found.file), config)
    : gone();
}

export const fileOriginRoutes: readonly Route[] = [
  route(
    ["GET", "HEAD"],
    "/fo/ping",
    "file-origin",
    withConfig((request, _env, config) =>
      // Only the file host answers; on PUBLIC_ORIGIN the path is as unknown as any other.
      new URL(request.url).origin === config.library.fileOrigin
        ? new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": config.origin, Vary: "Origin" } })
        : withPolicy(fail("not_found"), "api"),
    ),
  ),
  route(["GET", "HEAD"], "/b/:token/:rel*", "api", (request, env, match, ctx) =>
    withConfig((req, e, config) => serveBundle(req, e, config, match))(request, env, match, ctx),
  ),
  route(["GET", "HEAD"], "/p/:token/:rel*", "api", (request, env, match, ctx) =>
    withConfig((req, e, config) => servePreview(req, e, config, match))(request, env, match, ctx),
  ),
];
