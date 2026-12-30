// The stubbed upload routes the gallery's upload states use.
import { ok } from "./stubs.js";

/** The upload routes: a create answers with the next id, a part is one proxied PUT, a complete answers ready. @param {number} count */
export function routes(count) {
  let made = 0;
  /** @type {Record<string, (body: any) => any>} */
  const api = {
    "GET /api/uploads": () => ok({ uploads: [] }),
    "POST /api/uploads": (body) => {
      const n = ++made;
      return ok({
        uploadId: `g${n}`,
        fileId: `gf${n}`,
        partBytes: body.bytes,
        parts: 1,
        done: [],
        mode: "proxy",
        expiresAt: Date.now() + 24 * 60 * 60_000,
        urls: [{ n: 1, url: `/api/uploads/g${n}/parts/1` }],
      });
    },
  };
  for (let n = 1; n <= count; n++)
    api[`POST /api/uploads/g${n}/complete`] = () => ok({ state: "ready", file: { id: `gf${n}`, status: "ready" } });
  return api;
}
