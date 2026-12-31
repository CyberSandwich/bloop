// What a demo's own files look like, and the few pure parts of every session the screen's first load needs with it (a
// file of their own would be one more request there). No DOM, so the unit tests run them in Node.
/** @import {Item, Mode, Shown} from "../../../src/shared/protocol.ts" */

const PROTOCOL_PREFIX = "ms-powerpoint:ofv|u|";

// The demo account's item names are owned by src/shared/demo-catalog.ts (kept out of the pages' first load); this
// module owns the deck's page count and the id slug.
/** The deck's pre-rendered page count: public/img/demo-slide-1..N (tools/render-slides.py). */
const DECK_PAGES = 5;
export const demoId = (/** @type {string} */ name) => `demo-${name.split(".")[0]?.toLowerCase()}`;

/** A demo's file as slug and type: the account's own are known by it from one that somebody added. @param {Item} item @param {{mode: Mode, kind: string | null}} view */
const inDemo = (item, view) =>
  item.kind === "file" && !item.derived && view.mode === "demo" && view.kind === "owner"
    ? `${demoId(item.name)}.${item.type}`
    : "";
const isDeck = (/** @type {string} */ file) => file === "demo-deck.pptx";

/** The demo deck's pages, one AVIF and one WebP each (tools/render-slides.py). */
const SLIDES = Array.from({ length: DECK_PAGES }, (_, i) => `/img/demo-slide-${i + 1}`);

/** The https link inside a pushed link (protocol or plain), when it is on this origin; null otherwise. */
export function openTarget(/** @type {string} */ link, /** @type {string} */ origin) {
  try {
    const url = new URL(link.startsWith(PROTOCOL_PREFIX) ? link.slice(PROTOCOL_PREFIX.length) : link);
    return url.origin === origin ? url.href : null;
  } catch {
    return null;
  }
}

/** A remote command's seq (PAIR-13): the server's clock as the page knows it, always above the sender's last. */
export const nextSeq = (/** @type {number} */ last, /** @type {number} */ now) => Math.max(now, last + 1);

/**
 * The screen's report (`POST /api/screen/shown`): it names the view it was made on, so a report that lands after a
 * phone's step is dropped, never rewinding the slide (REL-13). It carries the builds shown and the page's total: 0 and 0
 * on the images route, where only pages turn.
 * @param {Shown} shown @param {number} seq @param {{v: number}} view
 */
export const reportBody = (shown, seq, view) => ({
  ...shown,
  step: shown.step ?? 0,
  steps: shown.steps ?? 0,
  seq,
  base: view.v,
});

/**
 * The pages of a file the screen shows itself: a demo account's pre-rendered deck, or a converted deck, one `s/<n>` a
 * page (its place in the bundle's pack, never a URL of its own); null for anything else (a file not converted).
 * @param {Item} item
 * @param {{mode: Mode, kind: string | null}} view
 */
export function pagesOf(item, view) {
  if (item.kind !== "file") return null;
  if (isDeck(inDemo(item, view))) return SLIDES;
  const count = item.derived?.slides ? item.derived.pages : null;
  return count ? Array.from({ length: count }, (_, i) => `s/${i + 1}`) : null;
}

/** The demo account's own photo, as this site has it: `<path>.webp`, and `<path>-thumb.webp`; null for any other item. @param {Item} item @param {{mode: Mode, kind: string | null}} view */
export const photoOf = (item, view) => {
  const [, id] = /^(demo-(?:horizontal|vertical))\.jpg$/.exec(inDemo(item, view)) ?? [];
  return id ? `/img/${id}` : null;
};

/**
 * A row's thumbnail: a link's same-origin preview; in a demo account page 1 of the deck, the photo's own thumbnail;
 * null shows the type tile.
 * @param {Item} item
 * @param {{mode: Mode, kind: string | null}} view
 */
export function thumbOf(item, view) {
  if (item.kind === "link") return item.preview ?? null;
  if (item.kind !== "file") return null;
  const photo = photoOf(item, view);
  return isDeck(inDemo(item, view)) ? `${SLIDES[0]}.webp` : photo && `${photo}-thumb.webp`;
}
