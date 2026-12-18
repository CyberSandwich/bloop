// What an item looks like in a media box: the pane's, the information sheet's and the large view's. A tile for what has no
// picture (a folder, a failed or converting file), the file's own picture, film or text page, or the rendition's pages with
// the halves that turn them. What arrives later (a link, a page, the text) calls `repaint`, which draws the box again.
/** @import {Item} from "./tree.js" */

import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { V } from "../core/copy-library-pane.js";
import { loader, setProgress } from "../core/loader.js";
import { failedTile, kindTile, ring } from "../core/tiles.js";
import { el } from "../core/ui.js";
import { playerOf } from "../shared/links.js";
import { GLYPHS, glyphsOf } from "./glyph.js";
import { linkOf, textOf } from "./links.js";
import { picture } from "./list.js";
import { PANE_ICONS } from "./pane-icons.js";
import { need } from "./regions.js";
import { sourceOf } from "./source.js";
import { isLink } from "./tree.js";

const draw = glyphsOf({ ...GLYPHS, ...PANE_ICONS });

/** A thumbnail's mark: a folder's own, or the kind's tile on its palette. @param {Item} it */
export function bigTile(it) {
  if (it.isFolder) return el("div", { class: "fm-big" }, picture(it));
  return el("div", { class: `fm-big fm-k fm-k-${it.palette}` }, [kindTile(it)]);
}

/** Whether the item has a picture of its own to show small (a stack's card). @param {Item} it */
export const hasPic = (it) => !it.isFolder && it.status !== "uploading" && it.thumb !== null;

/** The boxes drawn before something they wait for arrived (a link, a page, a text): each is drawn again once, when any does. @type {Set<() => void>} */
const waiting = new Set();

const arrived = () => {
  const boxes = [...waiting];
  waiting.clear();
  for (const repaint of boxes) repaint();
};

/** The links of the items shown, by `id:asset`, once they are in. @type {Map<string, {base: string, exp: number}>} */
const bases = new Map();
/** @type {Set<string>} */
const asked = new Set();

/**
 * The item's link when it is in; else null, the link is asked for (once) and the box drawn again when it comes.
 * @param {Item} it @param {"bundle" | "original"} asset @param {() => void} repaint
 */
function baseOf(it, asset, repaint) {
  const key = `${it.id}:${asset}`;
  const held = bases.get(key);
  if (held && held.exp - Date.now() > 0) return held.base;
  waiting.add(repaint);
  if (!asked.has(key)) {
    asked.add(key);
    void linkOf(it.id, asset).then((link) => {
      asked.delete(key);
      if (link) bases.set(key, link);
      arrived();
    });
  }
  return held?.base ?? null;
}

/** The text pages read, by item id (null: it did not load); each box takes a copy, the pane and the large view showing one. @type {Map<string, Node[] | null>} */
const texts = new Map();

/** @param {Item} it @param {string} base @param {() => void} repaint @returns {HTMLElement} */
function textPage(it, base, repaint) {
  const page = el("div", { class: "fm-text" });
  const held = texts.get(it.id);
  if (held !== undefined) page.replaceChildren(...(held ? held.map((n) => n.cloneNode(true)) : [failed()]));
  else {
    waiting.add(repaint);
    void textOf(it, base).then((nodes) => {
      texts.set(it.id, nodes);
      arrived();
    });
  }
  return page;
}
const failed = () => el("p", { class: "fm-text-cut" }, [V.textFailed]);

/**
 * A drawn page is one canvas, which only one box can hold: the pane and the large view each read the deck they show, by
 * item.
 * @typedef {"pane" | "large"} Place
 * @type {Map<string, {id: string, place: Place, base: string, deck: ReturnType<typeof import("../core/live-pages.js").openDeck>}>}
 */
const decks = new Map();
/** @type {typeof import("../core/live-pages.js") | null} */
let pagesApi = null;

/** The page reader of an item's rendition, once live-pages is in; null before. @param {Item} it @param {string} base @param {Place} place */
function deckOf(it, base, place) {
  const key = `${place}:${it.id}`;
  const held = decks.get(key);
  if (held?.base === base) return held.deck;
  if (!pagesApi) {
    void import("../core/live-pages.js").then((m) => {
      pagesApi = m;
      arrived();
    });
    return null;
  }
  held?.deck.stop();
  const deck = pagesApi.openDeck(`${base}/`, arrived);
  decks.set(key, { id: it.id, place, base, deck });
  return deck;
}

/** Frees the pages of every deck of a place but the ones named. @param {Place} place @param {ReadonlySet<string>} keep */
export function dropDecks(place, keep) {
  for (const [key, held] of decks)
    if (held.place === place && !keep.has(held.id)) {
      held.deck.stop();
      decks.delete(key);
    }
}

/** The page `n` (1-based) of an item's open deck, for the swipe's neighbour. @param {Place} place @param {string} id @param {number} n */
export const shotAt = (place, id, n) => decks.get(`${place}:${id}`)?.deck.shot(n);

/** A copy of a drawn page, for the neighbour a swipe brings in: the page's own canvas stays where it is shown. @param {HTMLCanvasElement} from */
export function copyOf(from) {
  const to = /** @type {HTMLCanvasElement} */ (el("canvas", { "aria-hidden": "true" }));
  to.width = from.width;
  to.height = from.height;
  to.getContext("2d")?.drawImage(from, 0, 0);
  return to;
}

/** The box takes the picture's own shape once it is known. @param {HTMLElement} pic @param {number} w @param {number} h */
const shape = (pic, w, h) => {
  if (w && h) pic.parentElement?.style.setProperty("--ar", String(w / h));
};

/**
 * Resolves once the box's face has what sets its size: a page drawn where its loader stood, or a picture's or video's
 * shape on the box (`shape` sets --ar on load, which a cached picture's `complete` runs ahead of); or failed, which is
 * as settled. A video with sources fails on its last source, an error that never reaches the video itself.
 * @param {HTMLElement} box @returns {Promise<void>}
 */
export const settled = (box) =>
  new Promise((done) => {
    const face = box.firstElementChild;
    if (face?.matches(".loader")) {
      const watch = new MutationObserver(() => {
        if (face.parentElement === box) return;
        watch.disconnect();
        void settled(box).then(done);
      });
      return watch.observe(box, { childList: true });
    }
    const shaped = box.style.getPropertyValue("--ar") !== "";
    if (face?.localName === "img" && !shaped) {
      for (const type of ["load", "error"]) face.addEventListener(type, () => done(), { once: true });
      return;
    }
    const video = /** @type {HTMLVideoElement | null} */ (face?.localName === "video" ? face : null);
    if (video && !shaped && video.networkState !== HTMLMediaElement.NETWORK_NO_SOURCE) {
      video.addEventListener("loadedmetadata", () => done(), { once: true });
      video.addEventListener(
        "error",
        (e) => (e.target === video.lastElementChild || e.target === video) && done(),
        true,
      );
      return;
    }
    done();
  });

/** @param {1 | -1} d @param {boolean} off @param {boolean} large */
function flipHalf(d, off, large) {
  const label = d < 0 ? V.prevSlide : V.nextSlide;
  return el(
    "button",
    {
      class: `fm-flip ${d < 0 ? "prev" : "next"}`,
      type: "button",
      "data-act": large ? "large-flip" : "flip",
      "data-arg": String(d),
      "aria-label": label,
      title: C.tip(label, large ? (d < 0 ? "←" : "→") : ""),
      ...(off ? { disabled: "" } : {}),
    },
    [el("i", { class: "fm-zone" }, [el("span", { class: "glass" }, [draw(d < 0 ? "chevron-left" : "chevron-right")])])],
  );
}

/**
 * The rendition's page `n` (0-based) as the box holds it: the page, or its loader while it is read, with the halves that
 * turn a deck.
 * @param {Item} it @param {number} n @param {boolean} large @param {boolean} first show page 1 alone
 * @param {() => void} repaint @returns {Node[]}
 */
function pagesBox(it, n, large, first, repaint) {
  const base = baseOf(it, "bundle", repaint);
  const deck = base ? deckOf(it, base, large ? "large" : "pane") : null;
  const shot = deck?.shot(n + 1);
  // The next page is read while this one is looked at, so a step rarely waits.
  if (shot?.ready && n + 1 < it.pages) deck?.shot(n + 2);
  if (!shot?.ready && !shot?.failed) waiting.add(repaint);
  // The box takes the page's shape once the canvas is in it.
  else if (shot?.ready) queueMicrotask(() => shape(shot.node, shot.node.width, shot.node.height));
  const face = shot?.ready
    ? shot.node
    : shot?.failed
      ? el("p", { class: "small" }, [V.textFailed])
      : loader(it.name, n === 0 ? it.thumb : null);
  if (first || it.pages < 2 || it.glyph !== "deck") return [face];
  const count = el("p", { class: "count-pill glass" }, [large ? "" : `${n + 1} / ${it.pages}`]);
  return [face, flipHalf(-1, n === 0, large), flipHalf(1, n === it.pages - 1, large), ...(large ? [] : [count])];
}

/**
 * Turns a deck's box to page `n` (0-based) where it stands: the page is replaced and the halves and count follow, but the
 * halves themselves stay, so a tap still reaches its click on the half (core/swipe.js ends a running turn only on a drag).
 * @param {HTMLElement} box @param {Item} it @param {number} n @param {boolean} large @param {() => void} repaint
 */
export function showPage(box, it, n, large, repaint) {
  const [face] = pagesBox(it, n, large, false, repaint);
  const old = box.firstElementChild;
  if (face && old !== face) old?.replaceWith(face);
  /** @type {HTMLButtonElement | null} */ for (const [d, off] of /** @type {const} */ ([
    ["prev", n === 0],
    ["next", n === it.pages - 1],
  ]))
    box.querySelector(`.fm-flip.${d}`)?.toggleAttribute("disabled", off);
  const count = box.querySelector(".count-pill");
  if (count && !large) count.textContent = `${n + 1} / ${it.pages}`;
}

/** A file's picture or film in the box. @param {Item} it @param {boolean} large @param {() => void} repaint @returns {Node[]} */
function inline(it, large, repaint) {
  const src = sourceOf(it);
  const base = baseOf(it, src.asset, repaint);
  if (!base) return [loader(it.name, it.thumb)];
  const url = (/** @type {string} */ rel) => (rel ? `${base}/${rel}` : base);
  if (src.show === "video") {
    const video = el(
      "video",
      { controls: "", muted: "", playsinline: "", preload: "metadata", ...(large ? { autoplay: "" } : {}) },
      src.rels.map((rel) => el("source", { src: url(rel) })),
    );
    video.addEventListener("loadedmetadata", () => shape(video, video.videoWidth, video.videoHeight), { once: true });
    return [video];
  }
  const img = el("img", { src: url(src.rels[0] ?? ""), alt: "" });
  img.addEventListener("load", () => shape(img, img.naturalWidth, img.naturalHeight), { once: true });
  return [img];
}

/** The player region once it is in (null: it did not load; undefined: not asked yet). @type {import("./link-player.js").Player | null | undefined} */
let player;

/** The player of a video link in its box, or what stands in while its region loads (a failed one leaves the link's tile). @param {Item} it @param {() => void} repaint @returns {Node[]} */
function playerBox(it, repaint) {
  if (player === undefined) {
    waiting.add(repaint);
    void need("player").then((m) => {
      player = m;
      arrived();
    });
  }
  return player ? player.frame(it) : player === null ? [bigTile(it)] : [loader(it.name, it.pic ?? null)];
}

/**
 * A link's box: the player itself in the large view, else its picture (a video's with Play over it), else its tile.
 * @param {Item} it @param {boolean} large @param {() => void} repaint @returns {Node[]}
 */
function linkMedia(it, large, repaint) {
  const plays = playerOf(it.url ?? "") !== null;
  if (large && plays) return playerBox(it, repaint);
  if (!it.pic) return [bigTile(it)];
  const img = el("img", { src: it.pic, alt: "" });
  img.addEventListener("load", () => shape(img, img.naturalWidth, img.naturalHeight), { once: true });
  img.addEventListener("error", () => img.replaceWith(bigTile(it)), { once: true });
  if (!plays) return [img];
  const play = el(
    "button",
    {
      class: "fm-yt-play glass",
      type: "button",
      "data-act": "play",
      "data-arg": it.id,
      title: M.link.play,
      "aria-label": M.link.play,
    },
    [draw("play")],
  );
  return [img, play];
}

/**
 * What the box holds for one item. `sheet`: the information sheet, which says what the item is and leaves reading to Open.
 * @param {Item} it @param {{large?: boolean, sheet?: boolean, slide?: number, repaint: () => void}} o @returns {Node[]}
 */
export function mediaOf(it, { large = false, sheet = false, slide = 0, repaint }) {
  if (it.status === "converting")
    return [
      el("div", { class: `fm-big fm-k fm-k-${it.palette}` }, [
        el("span", { class: "thumb fm-k fm-conv", role: "img", "aria-label": F.converting }, ring(it.progress)),
      ]),
    ];
  // How far it is comes from `sent` (paintUp), in place.
  if (it.status === "uploading") return [loader(it.name, null), el("span", { class: "fm-pct", "data-pct": it.id })];
  if (it.status === "failed") return [el("div", { class: "fm-big" }, [failedTile("thumb", F.failed)])];
  if (isLink(it)) return linkMedia(it, large, repaint);
  const { show } = sourceOf(it);
  // A document is a column of pages in a wide pane; here its first only, still. A deck turns.
  if (show === "pages")
    return pagesBox(it, Math.min(slide, it.pages - 1), large, sheet && it.glyph !== "deck", repaint);
  if (show === "text") {
    if (sheet) return [bigTile(it)];
    const base = baseOf(it, "original", repaint);
    return base ? [textPage(it, base, repaint)] : [loader(it.name, it.thumb)];
  }
  return show === "none" ? [bigTile(it)] : inline(it, large, repaint);
}

/**
 * An upload's fill (a row's, or the pane's, which sits before its percentage) and the percentage, from how far each file
 * is. @param {ParentNode} root @param {Readonly<Record<string, number>>} [sent]
 */
export function paintUp(root, sent) {
  /** @param {Element | null} bar @param {string | undefined} id */
  const fill = (bar, id) => bar && setProgress(/** @type {HTMLElement} */ (bar), sent?.[id ?? ""] ?? 0);
  for (const row of root.querySelectorAll(".fm-row.upload"))
    fill(row.querySelector(".loader"), /** @type {HTMLElement} */ (row).dataset.id);
  for (const pct of root.querySelectorAll("[data-pct]")) {
    const id = /** @type {HTMLElement} */ (pct).dataset.pct;
    fill(pct.previousElementSibling, id);
    pct.textContent = V.uploadingPct(Math.round((sent?.[id ?? ""] ?? 0) * 100));
  }
}
