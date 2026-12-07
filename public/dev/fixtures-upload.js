// The gallery's states for adding files to /library (fixtures.js registers them with its own builders). Each is reached
// the way a person reaches it: files dragged over the page or pasted onto it (steps.js), against a stubbed upload route
// whose parts land (`parts: "ok"`) or never finish (`"hang"`).
import { ok } from "./stubs.js";

const MB = 1024 * 1024;
const SIZE = 40_000;
const FILES = [
  ["Quarterly Review.pptx", SIZE],
  ["Budget.xlsx", SIZE],
  ["Site Notes.pdf", SIZE],
];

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
        mode: "proxy",
        urls: [{ n: 1, url: `/api/uploads/g${n}/parts/1` }],
      });
    },
  };
  for (let n = 1; n <= count; n++)
    api[`POST /api/uploads/g${n}/complete`] = () => ok({ state: "ready", file: { id: `gf${n}`, status: "ready" } });
  return api;
}

/** @param {{library: (id: string, title: string, reply: any, steps?: object[]) => any, listed: (o: object) => any}} b */
export function uploadStates({ library, listed }) {
  /** @param {string} id @param {string} title @param {object} o */
  const state = (
    id,
    title,
    { reply = listed({}), steps = [], api = {}, parts = undefined } = /** @type {any} */ ({}),
  ) => {
    const made = library(id, title, reply, steps);
    Object.assign(made.api, api);
    if (parts) made.parts = parts;
    return made;
  };
  const nearFull = listed({ quota: { used: 4_700_000, reserved: 0, limit: 5 * MB } });
  return [
    state("l-upload-drag-target", "Upload: files held over the page", { steps: [{ drag: [FILES[0]] }] }),
    state("l-upload-many", "Upload: three files going", {
      steps: [{ paste: FILES }],
      api: routes(3),
      parts: "hang",
    }),
    state("l-upload-waiting-network", "Upload: waiting for the network", {
      steps: [{ paste: [FILES[0]] }, { offline: ".up-pill" }],
      api: routes(1),
      parts: "hang",
    }),
    state("l-upload-paused", "Upload: paused after a reload", {
      reply: listed({
        uploads: [
          {
            uploadId: "gp1",
            fileId: "gpf1",
            name: "Quarterly Deck.pptx",
            bytes: 80 * MB,
            createdAt: Date.now() - 60_000,
          },
        ],
      }),
      api: { "GET /api/uploads": () => ok({ uploads: [{ id: "gp1", name: "Quarterly Deck.pptx", bytes: 80 * MB }] }) },
    }),
    state("l-upload-refused-group", "Upload: three files not added", {
      steps: [
        {
          paste: [
            ["Archive.zip", 1000],
            ["Setup.exe", 1000],
            ["Disk.dmg", 1000],
          ],
        },
      ],
    }),
    state("l-upload-quota-over", "Upload: more than the space left", {
      reply: nearFull,
      steps: [{ paste: [["Big Deck.pptx", 600_000]] }],
    }),
    state("l-upload-duplicate", "Upload: already in the library", {
      steps: [{ paste: [FILES[0]] }],
      api: {
        ...routes(0),
        "POST /api/uploads": () => ok({ duplicate: { fileId: "gf0", name: "Quarterly Review.pptx" } }),
      },
    }),
    state("l-upload-done", "Upload: saved", { steps: [{ paste: [FILES[0]] }], api: routes(1), parts: "ok" }),
  ];
}
