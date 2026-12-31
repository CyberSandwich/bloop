// A saved link's stored icon or picture, as the two routes that serve one read it (LINK-04): routes/fileorigin.ts by a
// preview's token, routes/session-library.ts by the presenting phone's sign-in. The type comes from the stored key's
// extension, which the fetch set from the bytes' magic, so what is served is a raster picture and nothing else.
import type { Env } from "../env.ts";
import { bucketOf } from "./bucket.ts";
import { linkAssetKey } from "./link-store.ts";
import { IMAGE_TYPES } from "./links.ts";
import { libDbOf, type Pinned } from "./store.ts";

/** The answer that carries it, with no policy yet; null: the link is gone, has none, or `pinned` may not read it. */
export async function linkAsset(
  env: Env,
  id: string,
  rel: "icon" | "pic",
  pinned: Pinned,
  head = false,
): Promise<Response | null> {
  const key = await linkAssetKey(libDbOf(env.DB), id, rel, pinned);
  const type = key && IMAGE_TYPES[key.slice(key.lastIndexOf(".") + 1)];
  const object = key && type ? await bucketOf(env.LIBRARY).get(key) : null;
  if (!object || !type) return null;
  return new Response(head ? null : object.body, {
    headers: { "Content-Type": type, "Content-Length": String(object.size) },
  });
}
