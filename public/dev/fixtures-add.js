// The gallery's states for Add a File on the phone (fixtures.js registers them with its own builders). Each is reached
// the way a person reaches it: files picked in the file input (steps.js `pick`) against a stubbed /api/stage whose parts
// land or never finish (stubs.js `parts`). The view lists the staged rows a pushed view would, under the same ids the
// stubbed create answers with, so a row joins its file as it does live.
import { ok } from "./stubs.js";

const SIZE = 40_000;

/** The stage routes: a create answers with the next id from `ids`, a part is one proxied PUT, a complete answers ready. @param {string[]} ids */
function routes(ids) {
  let made = 0;
  /** @type {Record<string, (body: any) => any>} */
  const api = {
    "POST /api/stage": (body) => {
      const n = ++made;
      return ok({
        uploadId: `up${n}`,
        fileId: ids[n - 1] ?? `up${n}`,
        partBytes: body.bytes,
        parts: 1,
        done: [],
        mode: "proxy",
        expiresAt: Date.now() + 24 * 60 * 60_000,
        urls: [{ n: 1, url: `/api/stage/up${n}/parts/1` }],
      });
    },
  };
  ids.forEach((id, i) => {
    api[`POST /api/stage/up${i + 1}/complete`] = () => ok({ state: "ready", file: { id, status: "ready" } });
  });
  return api;
}

/** @param {string} id @param {string} name @param {string} type @param {boolean} ready */
const staged = (id, name, type, ready) => ({
  id,
  name,
  type,
  size: SIZE,
  ready,
});

/** @param {{phone: any, phoneView: any, demo: object, file: any, ends: any}} b */
export function addStates(b) {
  /** @param {string} id @param {string} title @param {object} view @param {{pick?: [string, number][], ids?: string[], parts?: "ok" | "hang" | "part"}} [o] */
  const state = (id, title, view, { pick = [], ids = [], parts = undefined } = {}) => {
    const made = b.phone(id, title, b.phoneView(view), {
      steps: pick.length ? [{ pick }] : [],
    });
    if (pick.length) Object.assign(made.api, routes(ids));
    if (parts) /** @type {any} */ (made).parts = parts;
    return made;
  };
  const photo = (/** @type {string} */ name) => b.file("g1", name, "jpg");
  return [
    state("p-add-pick", "Add a File: the list with its Add a File row", {
      ...b.demo,
    }),
    state(
      "p-add-uploading",
      "Add a File: two files sending",
      {
        ...b.demo,
        staged: [staged("st1", "Handout.pdf", "pdf", false)],
      },
      {
        pick: [
          ["Handout.pdf", SIZE],
          ["Quarterly Review.pptx", SIZE],
        ],
        ids: ["st1", "st2"],
        parts: "part",
      },
    ),
    state("p-add-ready", "Add a File: two files ready, ticked with the list", {
      ...b.demo,
      staged: [staged("st1", "Site Photo.jpg", "jpg", true), staged("st2", "Handout.pdf", "pdf", true)],
    }),
    state("p-guest-ready", "Guest: one file sent", {
      kind: "guest",
      staged: [staged("st1", "Site Photo.jpg", "jpg", true)],
    }),
    state(
      "p-add-refused",
      "Add a File: three picks not taken, one toast",
      { ...b.demo, dropMaxBytes: 100_000 },
      {
        pick: [
          ["Setup.exe", 1000],
          ["Empty.pdf", 0],
          ["Long Clip.mp4", 200_000],
        ],
      },
    ),
    state(
      "p-add-held",
      "Add a File: Approve held while one file still sends",
      {
        ...b.demo,
        staged: [staged("st1", "Handout.pdf", "pdf", true), staged("st2", "Quarterly Review.pptx", "pptx", false)],
      },
      // Its part stalls part way, so the held Approve shows its fill (a deck: a photo is compressed first, and the
      // stand-in bytes never decode, so it would never send).
      { pick: [["Quarterly Review.pptx", SIZE]], ids: ["st2"], parts: "part" },
    ),
    // The hardest frame: the list's deck ticked, two added files ready and ticked, one not taken (a toast), one still
    // sending (its ring part way, ticked, so Present waits for it).
    state(
      "p-add-mixed",
      "Add a File: files ready and ticked, one not taken, one sending, Present waiting",
      {
        kind: "guest",
        dropMaxBytes: 100_000,
        staged: [
          staged("st1", "Site Photo.jpg", "jpg", true),
          staged("st2", "Handout.pdf", "pdf", true),
          staged("st3", "Quarterly Review.pptx", "pptx", false),
        ],
      },
      {
        pick: [
          ["Quarterly Review.pptx", SIZE],
          ["Setup.exe", 1000],
        ],
        ids: ["st3"],
        parts: "part",
      },
    ),
    // The chooser's frame: the demo list with its folder, the deck ticked, one added file sending (its ring stalled
    // part way) and one not taken for its type, in a toast.
    state(
      "p-choose-folder",
      "Choose from your files: a folder, the deck ticked, one sending, one not taken",
      {
        ...b.demo,
        dropMaxBytes: 100_000,
        staged: [staged("st1", "Quarterly Review.pptx", "pptx", false)],
      },
      {
        pick: [
          ["Quarterly Review.pptx", SIZE],
          ["Setup.exe", 1000],
        ],
        ids: ["st1"],
        parts: "part",
      },
    ),
    state("p-add-approved", "Add a File: approved with the list, opens on the first", {
      ...b.demo,
      state: "open",
      ...b.ends(),
      // A name the demo has a picture for (core/demo.js).
      items: [photo("Horizontal.jpg"), b.file("demo-deck", "Deck.pptx", "pptx", "deck")],
    }),
  ];
}
