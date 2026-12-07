// Pure parts of the demo screen's viewer (viewer.js) and the demo phone's rows. No DOM, so the unit tests run them in Node.
/** @import {Item, Mode, Shown} from "../../../src/shared/protocol.ts" */
import { FORMATS, isFormat } from "../shared/formats.js";

const PROTOCOL_PREFIX = "ms-powerpoint:ofv|u|";

// The demo account's item names are owned by src/shared/demo-catalog.ts (kept out of the pages' first load); this
// module owns the deck's page count and the id slug.
/** The deck's pre-rendered page count: public/img/demo-slide-1..N (tools/render-slides.py). */
export const DECK_PAGES = 5;
export const demoId = (/** @type {string} */ name) => `demo-${name.split(".")[0]?.toLowerCase()}`;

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

/** A link's name ends in its type (mintLink). */
export const isVideoLink = (/** @type {string} */ url) => {
  const ext = new URL(url).pathname.split(".").pop() ?? "";
  return isFormat(ext) && FORMATS[ext].glyph === "video";
};

/** How a document shows: portrait pages (taller than wide) scroll as one column; slides page one at a time. */
export const pageMode = (/** @type {number} */ width, /** @type {number} */ height) =>
  height > width ? "scroll" : "paged";

/** The page after a step, held at either end. */
export const stepPage = (/** @type {number} */ at, /** @type {number} */ by, /** @type {number} */ count) =>
  Math.min(count - 1, Math.max(0, at + by));

/** A remote command's seq (PAIR-13): the clock, always above the sender's last. */
export const nextSeq = (/** @type {number} */ last, now = Date.now()) => Math.max(now, last + 1);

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

/** The tap zones: the slide box's halves. @param {{left: number, top: number, width: number, height: number}} box */
export const halves = (box) => [
  { ...box, width: box.width / 2 },
  { ...box, left: box.left + box.width / 2, width: box.width / 2 },
];

/**
 * The pages of a file the screen shows itself: a demo account's pre-rendered deck, or a converted deck, one `s/<n>` a
 * page (its place in the bundle's pack, never a URL of its own); null for anything else (a guest's own file has none).
 * @param {Item} item
 * @param {{mode: Mode, kind: string | null}} view
 */
export function pagesOf(item, view) {
  if (item.kind !== "file") return null;
  if (view.mode === "demo") return view.kind === "owner" && item.type === "pptx" ? SLIDES : null;
  const count = item.derived?.slides ? item.derived.pages : null;
  return count ? Array.from({ length: count }, (_, i) => `s/${i + 1}`) : null;
}

/**
 * A row's thumbnail: a link's same-origin preview; a converted file's, once its bundle link is known; in a demo
 * account page 1 of the deck, the photo's own thumbnail; null shows the type tile.
 * @param {Item} item
 * @param {{mode: Mode, kind: string | null}} view
 * @param {string | null} [bundle] the item's bundle link, `.../b/<token>/`
 */
export function thumbOf(item, view, bundle = null) {
  if (item.kind === "link") return item.preview ?? null;
  if (bundle && item.derived) return `${bundle}t.webp`;
  if (view.mode === "demo" && pagesOf(item, view)) return `${SLIDES[0]}.webp`;
  return view.mode === "demo" && view.kind === "owner" && item.type === "jpg"
    ? `/img/${demoId(item.name)}-thumb.webp`
    : null;
}
