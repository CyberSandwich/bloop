// The files of a copy: which stored piece the last part of an address means, by its manifest, and the read of it.
import { MIB } from "../../public/js/shared/units.js";
import { copyKey, type FileManifest } from "../shared/public/manifest.ts";

/** A larger PDF is not served. */
const PDF_MAX_BYTES = 100 * MIB;

/** A file of the copy, whole or one page's [start, length] in a width's pack. */
export interface Piece {
  file: string;
  span: readonly [number, number] | null;
}

const PAGE = /^p\/([1-9]\d{0,5})-(\d{2,4})\.webp$/;
const IMAGE = /^image-(\d{4})\.jpg$/;

/** Null for what the manifest does not name. The file is spelled from the manifest, never from `part`. */
export function pieceOf(manifest: FileManifest, part: string): Piece | null {
  if (part === "thumb.webp") return { file: "t.webp", span: null };
  if (part === "file.pdf") return manifest.pdf ? { file: "doc.pdf", span: null } : null;
  const image = IMAGE.exec(part);
  if (image) {
    const width = manifest.image.find((w) => String(w) === image[1]);
    return width ? { file: `i/${width}.jpg`, span: null } : null;
  }
  const page = PAGE.exec(part);
  const width = page && Object.keys(manifest.packs).find((w) => w === page[2]);
  const span = page && width ? manifest.packs[width]?.[Number(page[1]) - 1] : undefined;
  return span && span[1] > 0 ? { file: `s/${width}.pack`, span } : null;
}

/** The inner address of a piece, which is its cache key: one for each copy, file and place in it. */
export const pathOf = (slug: string, copy: string, { file, span }: Piece): string =>
  `/${slug}/${copy}/${file}${span ? `?${span[0]}-${span[1]}` : ""}`;

const TYPES: Record<string, string> = {
  webp: "image/webp",
  pack: "image/webp",
  jpg: "image/jpeg",
  pdf: "application/pdf",
};

/** The piece at a `pathOf` address as a full 200, from which the cache cuts ranges itself; null when it is not there. */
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
