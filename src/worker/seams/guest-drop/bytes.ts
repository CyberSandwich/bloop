// Byte helpers shared by the guest-drop validators (validate.ts, formats.ts, pdf-scan.ts) and the stream readers of the converter and thumbnails.

export const latin1 = new TextDecoder("latin1");

export const ascii = (b: Uint8Array, at: number, length: number): string => latin1.decode(b.subarray(at, at + length));

export const startsWith = (b: Uint8Array, s: string): boolean => s.length <= b.length && ascii(b, 0, s.length) === s;

/** The major brand of an ISO base media file (`ftyp` at offset 4), or null. */
export const majorBrand = (head: Uint8Array): string | null =>
  head.length >= 12 && ascii(head, 4, 4) === "ftyp" ? ascii(head, 8, 4) : null;

/** Inflates `data` (zlib or raw deflate) up to `limit` bytes; null when it is corrupt, has trailing bytes or is larger. */
export async function inflate(
  data: Uint8Array,
  limit: number,
  format: "deflate" | "deflate-raw",
): Promise<Uint8Array | null> {
  // A stream over `data` itself and one copy of the output: a Blob on either side would copy the bytes again.
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(data as Uint8Array<ArrayBuffer>);
      controller.close();
    },
  });
  try {
    return await readCapped(source.pipeThrough(new DecompressionStream(format)), limit);
  } catch {
    return null;
  }
}

/** The parts as one new array. */
export function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Reads a stream up to `limit` bytes; null when it is longer (the rest is cancelled). A read error throws. */
export async function readCapped(
  stream: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return concat(...chunks);
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
}
