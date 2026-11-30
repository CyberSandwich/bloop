// A converted item's bundle on the file origin (seam: open path): the link a viewer item is read through, and the one
// way an asset of it is answered. The route resolves the owner, the prefix and the stored set from D1 and the answer
// reads R2; this module holds neither, so the fixed type per asset is written once (OPEN-08, LIB-05).
import { sha256Hex } from "../../ids.ts";
import type { Resolved } from "../file-source/index.ts";
import { type MintedLink, newToken } from "./links.ts";
import { type Bytes, CONTENT_TYPES, serveBytes } from "./stream.ts";

/** The type an asset is served as, by its stored name alone: the bytes decide nothing, and with `nosniff` nothing runs as another type. */
const TYPES: readonly (readonly [RegExp, string])[] = [
  [/\.webp$/, "image/webp"],
  [/\.json$/, "application/json"],
  [/\.pdf$/, "application/pdf"],
  [/\.mp4$/, "video/mp4"],
  [/\.jpg$/, "image/jpeg"],
  [/\.pack$/, "application/octet-stream"],
];

/** The fixed type of a stored name; a name outside the stored grammar never reaches here, and would be opaque bytes. */
const assetType = (rel: string): string =>
  TYPES.find(([pattern]) => pattern.test(rel))?.[1] ?? "application/octet-stream";

/** The link a viewer item's bundle is read through: `<origin>/b/<token>/`, the asset's stored name after it. */
export async function mintBundleLink(screenRef: string, origin: string): Promise<MintedLink> {
  const token = newToken(screenRef);
  return { token, tokenHash: await sha256Hex(token), purpose: "bundle", url: `${origin}/b/${token}/` };
}

/** One stored asset, already checked against the item's stored set: its name, its checked size and its bytes. */
export interface Asset {
  rel: string;
  size: number;
  body: Bytes["body"];
}

/** Every asset reads in ranges: a pack is read one page at a time, a video by its player. */
export const serveAsset = (request: Request, asset: Asset): Promise<Response> =>
  serveBytes(request, {
    contentType: assetType(asset.rel),
    size: asset.size,
    ranged: true,
    policy: "file-bundle",
    body: asset.body,
  });

/** A library file's own bytes, for the preview of a photo or a film: the type of its extension, in ranges, sandboxed. */
export const serveOriginal = (request: Request, file: Resolved): Promise<Response> =>
  serveBytes(request, {
    contentType: CONTENT_TYPES[file.type],
    size: file.size,
    ranged: true,
    policy: "file-bundle",
    body: (range) => file.body(range),
  });
