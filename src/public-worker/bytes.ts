// The files of a copy: which stored piece the last part of an address means, by its manifest, and the read of it.
import { MIB } from "../../public/js/shared/units.js";
import { copyKey, type FileManifest } from "../shared/public/manifest.ts";
import type { ByteRange } from "../worker/seams/open-path/range.ts";

/** A larger PDF is not served. */
const PDF_MAX_BYTES = 100 * MIB;

/** A file of the copy, whole or one page's [start, length] in a width's pack. */
export interface Piece {
  file: string;
  span: readonly [number, number] | null;
}

const PAGE = /^p\/([1-9]\d{0,5})-(\d{2,4})\.webp$/;
// `i/<w>.jpg` is what the Library's viewer shows, `image-<w>.jpg` what Download saves; one stored picture.
const IMAGE = /^(?:image-|i\/)(\d{4})\.jpg$/;
const PACK = /^s\/(\d{2,4})\.pack$/;
const ONE_RANGE = /^bytes=(\d{1,10})-(\d{1,10})$/;

/**
 * Null for what the manifest does not name. The file is spelled from the manifest, never from `part`. A pack is read one
 * page at a time: `range`, the request's, must be exactly a page's, so a pack is never served whole or cut elsewhere.
 */
export function pieceOf(manifest: FileManifest, part: string, range = ""): Piece | null {
  if (part === "thumb.webp") return { file: "t.webp", span: null };
  if (part === "file.pdf") return manifest.pdf ? { file: "doc.pdf", span: null } : null;
  const image = IMAGE.exec(part);
  if (image) {
    const width = manifest.image.find((w) => String(w) === image[1]);
    return width ? { file: `i/${width}.jpg`, span: null } : null;
  }
  const pack = PACK.exec(part);
  const page = PAGE.exec(part);
  const named = pack?.[1] ?? page?.[2];
  const width = Object.keys(manifest.packs).find((w) => w === named);
  if (!width) return null;
  const spans = manifest.packs[width] ?? [];
  const asked = pack ? ONE_RANGE.exec(range) : null;
  const span = page
    ? spans[Number(page[1]) - 1]
    : spans.find(([start, length]) => Number(asked?.[1]) === start && Number(asked?.[2]) === start + length - 1);
  return span && span[1] > 0 ? { file: `s/${width}.pack`, span } : null;
}

/**
 * What the Library's page reader asks a bundle for first (core/live-pages.js), made from the manifest alone: the file
 * of that name in a member's own bundle also says which slides are hidden and how they move, and is never served.
 */
export const slidesOf = ({ packs }: FileManifest): string => JSON.stringify({ packs, offsets: packs });

/** The inner address of a piece, which is its cache key: one for each copy, file and place in it. */
export const pathOf = (slug: string, copy: string, { file, span }: Piece): string =>
  `/${slug}/${copy}/${file}${span ? `?${span[0]}-${span[1]}` : ""}`;

const TYPES: Record<string, string> = {
  webp: "image/webp",
  pack: "image/webp",
  jpg: "image/jpeg",
  pdf: "application/pdf",
};

/** The piece at a `pathOf` address, always whole; null when it is not there. */
export async function readPiece(bucket: R2Bucket, address: URL): Promise<Response | null> {
  const [, slug = "", copy = "", ...rest] = address.pathname.split("/");
  const file = rest.join("/");
  const span = /^\?(\d+)-(\d+)$/.exec(address.search);
  const [offset, length] = [Number(span?.[1]), Number(span?.[2])];
  const object = await bucket.get(copyKey(slug, copy, file), span ? { range: { offset, length } } : undefined);
  if (!object) return null;
  if (span ? object.size < offset + length : file === "doc.pdf" && object.size > PDF_MAX_BYTES) {
    await object.body.cancel();
    return null;
  }
  return new Response(object.body, {
    headers: {
      "Content-Type": TYPES[file.slice(file.lastIndexOf(".") + 1)] as string,
      "Content-Length": String(span ? length : object.size),
    },
  });
}

/**
 * A part of a copy's PDF of `size` bytes as a 206, straight from the bucket: asked for a part, the cache in front of
 * `Bytes` gives the whole file. Null when it is not there.
 */
export async function readPart(
  bucket: R2Bucket,
  { slug, copy }: FileManifest,
  size: number,
  { offset, length }: ByteRange,
): Promise<Response | null> {
  if (size > PDF_MAX_BYTES) return null;
  const object = await bucket.get(copyKey(slug, copy, "doc.pdf"), { range: { offset, length } });
  if (!object) return null;
  // A copy never changes, so another size is a broken one.
  if (object.size !== size) {
    await object.body.cancel();
    return null;
  }
  return new Response(object.body, {
    status: 206,
    headers: {
      "Content-Type": TYPES.pdf as string,
      "Content-Length": String(length),
      "Content-Range": `bytes ${offset}-${offset + length - 1}/${size}`,
    },
  });
}
