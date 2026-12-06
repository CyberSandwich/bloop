// A body read to its end with its progress, for api.js (`onProgress`), loaded by the first read that asks for it.

/**
 * Reads a body to its end, reporting the share received: null when the length is unknown, as for an encoded body,
 * whose length counts other bytes than the reader sees.
 * @param {Response} res @param {(fraction: number | null) => void} onProgress @returns {Promise<Blob>}
 */
export async function readAll(res, onProgress) {
  const total = res.headers.get("Content-Encoding") ? 0 : Number(res.headers.get("Content-Length")) || 0;
  onProgress(total ? 0 : null);
  const reader = /** @type {ReadableStream<Uint8Array>} */ (res.body).getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.byteLength;
    if (total) onProgress(got / total);
  }
  return new Blob(/** @type {BlobPart[]} */ (chunks), { type: res.headers.get("Content-Type") ?? "" });
}
