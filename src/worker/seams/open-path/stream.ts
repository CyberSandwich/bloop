import { EXTS, FORMATS } from "../../../../public/js/shared/formats.js";
import type { FileType, OpenMode } from "../../../shared/protocol.ts";
import { type Policy, withPolicy } from "../../headers.ts";
import type { Resolved } from "../file-source/index.ts";
import { type OpenPath, sourceFailure } from "./index.ts";
import { type ByteRange, parseRange } from "./range.ts";

/** The types answered with `Accept-Ranges` and 206: the films, and the texts, which the screen reads the start of. */
const readsInRanges = (type: FileType): boolean => ["video", "text"].includes(FORMATS[type].kind);

/**
 * Fixed per type (formats.js), never from the bytes or the name: with `nosniff`, an image cannot run as anything else
 * (IMG-01).
 */
export const CONTENT_TYPES = Object.fromEntries(EXTS.map((ext) => [ext, FORMATS[ext].mime])) as Readonly<
  Record<FileType, string>
>;

/** Only the PDF view and the view of a picture, a film or a text are inline; every other purpose is an attachment, whatever the type. */
const policyFor = (purpose: OpenMode): Policy =>
  purpose === "pdf" ? "file-pdf" : purpose === "view" ? "file-image" : "file-pptx";

// Declared here because the Node tsconfig (tests) has no Workers types; undefined outside the Workers runtime.
declare const FixedLengthStream: (new (length: number) => TransformStream<Uint8Array, Uint8Array>) | undefined;

/** The runtime drops a Content-Length set by hand on a stream body; a FixedLengthStream keeps it. Node (unit tests) has none. */
function sized(stream: ReadableStream<Uint8Array>, length: number | null): ReadableStream<Uint8Array> {
  if (length === null || typeof FixedLengthStream === "undefined") return stream;
  const fixed = new FixedLengthStream(length);
  stream.pipeTo(fixed.writable).catch(() => {}); // a short source errors the response, which is the right outcome
  return fixed.readable;
}

/** What one answer needs: a fixed type, the size when known, whether it reads in ranges, the policy, and the bytes. */
export interface Bytes {
  contentType: string;
  size: number | null;
  ranged: boolean;
  policy: Policy;
  body: Resolved["body"];
}

/**
 * Answers a GET or HEAD from `file`: the whole body, or the one range a ranged file was asked for (416 when it cannot be
 * met). The one place a served body gets its length, range headers and policy, for `/f/` and the file origin's bundles.
 */
export async function serveBytes(request: Request, file: Bytes): Promise<Response> {
  const { policy } = file;
  const headers: Record<string, string> = { "Content-Type": file.contentType };
  // A video's player (or the viewer, one pack at a time, or a text's start) reads in ranges; everything else is answered whole, whatever Range says.
  const ranged = file.ranged && file.size !== null;
  if (ranged) headers["Accept-Ranges"] = "bytes";
  let range: ByteRange | null = null;
  const asked = request.method === "GET" ? request.headers.get("Range") : null;
  if (ranged && asked !== null && file.size !== null) {
    const parsed = parseRange(asked, file.size);
    if (parsed === "unsatisfiable") {
      return withPolicy(
        new Response(null, {
          status: 416,
          headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes */${file.size}` },
        }),
        policy,
      );
    }
    range = parsed;
  }
  let body: ReadableStream<Uint8Array> | null = null;
  let length = range ? range.length : file.size;
  // HEAD answers from the metadata: opening the stream would cost an upstream call for nothing.
  if (request.method !== "HEAD") {
    const opened = await file.body(range ?? undefined);
    if (!opened.ok) return sourceFailure(opened.error);
    // A source that did not honor the range sent the whole body: say so with a 200, never a 206 that lies.
    if (range && opened.length !== range.length) {
      range = null;
      length = file.size;
    }
    length = opened.length ?? length;
    body = sized(opened.stream, length);
  }
  if (length !== null) headers["Content-Length"] = String(length);
  if (range && file.size !== null) {
    headers["Content-Range"] = `bytes ${range.offset}-${range.offset + range.length - 1}/${file.size}`;
  }
  return withPolicy(new Response(body, { status: range ? 206 : 200, headers }), policy);
}

/** Carries the bytes through the Worker, unstored. Also the answer whenever a source has no URL to hand out. */
export class StreamOpenPath implements OpenPath {
  readonly mode = "stream";

  serve(request: Request, file: Resolved, purpose: OpenMode): Promise<Response> {
    return serveBytes(request, {
      contentType: CONTENT_TYPES[file.type],
      size: file.size,
      ranged: readsInRanges(file.type),
      policy: policyFor(purpose),
      body: (range) => file.body(range),
    });
  }
}
