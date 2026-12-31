// What an item looks like in a media box: the pane's, the information sheet's and the large view's. A tile for what has no
// picture (a folder, a failed or converting file), the file's own picture, film or text page, or the rendition's pages with
// the halves that turn them. What arrives later (a link, a page, the text) calls `repaint`, which draws the box again.
/** @import {Item} from "./tree.js" */

import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { V } from "../core/copy-library-pane.js";
import { ICONS as CORE } from "../core/icons.js";
import { loader } from "../core/loader.js";
import { pageCount } from "../core/page-count.js";
import { failedTile, kindTile, ring } from "../core/tiles.js";
import { el, icon } from "../core/ui.js";
import { playerOf } from "../shared/links.js";
import { GLYPHS, glyphsOf } from "./glyph.js";
import { linkOf, textOf } from "./links.js";
import { picture } from "./list.js";
import { moduleBox } from "./module-view.js";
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

/** The links of the items shown, by `id:asset`, once they are in; "" for one refused. @type {Map<string, {base: string, exp: number}>} */
const bases = new Map();
/** How long an answer stands, whatever it was: the box it redraws would else ask again at once, without end. */
const ANSWER_MS = 10_000;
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
      const exp = Math.max(link?.exp ?? 0, Date.now() + ANSWER_MS);
      bases.set(key, { base: link?.base ?? held?.base ?? "", exp });
      arrived();
    });
  }
  return held?.base ?? null;
}

/** The text pages read, by item id (null: it did not load); each box takes a copy, the pane and the large view showing one. @type {Map<string, Node[] | null>} */
const texts = new Map();
/** The texts on their way. @type {Set<string>} */
const reading = new Set();

/** @param {Item} it @param {() => Promise<Node[] | null>} read @param {() => void} repaint @returns {HTMLElement} */
function textPage(it, read, repaint) {
  const held = texts.get(it.id);
  if (held !== undefined)
    return el("div", { class: "fm-text" }, held ? held.map((n) => n.cloneNode(true)) : [failed()]);
  waiting.add(repaint);
  if (!reading.has(it.id)) {
    reading.add(it.id);
    void read().then((nodes) => {
      reading.delete(it.id);
      texts.set(it.id, nodes);
      // One that did not load is asked for again the next time it is opened.
      if (!nodes) setTimeout(() => texts.delete(it.id), ANSWER_MS);
      arrived();
    });
  }
  return loader(it.name, it.thumb);
}
const failed = () => el("p", { class: "fm-text-cut" }, [V.textFailed]);

/**
 * A drawn page is one canvas, which only one box can hold: the pane and the large view each read the deck they show, by
 * item; the large view's pages in a row read their own, small in the rail and full width in the phone's scroll.
 * @typedef {"pane" | "large" | "rail" | "scroll"} Place
 * @typedef {ReturnType<import("./tree.js").Reader> & {timing?: ReturnType<typeof import("../core/live-pages.js").openDeck>["timing"]}} Deck
 * @type {Map<string, {id: string, place: Place, base: any, deck: Deck}>}
 */
const decks = new Map();
/** The page reader (null: it did not load; undefined: not in yet). @type {typeof import("../core/live-pages.js") | null | undefined} */
let pagesApi;

/** How wide a place's pages are drawn and how many are kept, where not one page at the window's width: the rail's are the
 * smallest rendition, and pages in a row are kept as long as they are near (keepPages). @type {Partial<Record<Place, [number | undefined, number]>>} */
const DRAWN = { rail: [480, Infinity], scroll: [undefined, Infinity] };

/**
 * What reads an item's pages for a place: the item's own reader, else its rendition's, once its link and live-pages are in;
 * null before. @param {Item} it @param {Place} place @param {() => void} repaint @returns {Deck | null}
 */
function deckOf(it, place, repaint) {
  const key = `${place}:${it.id}`;
  const held = decks.get(key);
  const base = it.from ?? (pagesApi === null ? null : baseOf(it, "bundle", repaint));
  if (!base) return null;
  if (held?.base === base) return held.deck;
  if (it.from) {
    held?.deck.stop();
    const deck = it.from(arrived, DRAWN[place]?.[1]);
    decks.set(key, { id: it.id, place, base, deck });
    return deck;
  }
  if (!pagesApi) {
    void import("../core/live-pages.js").then(
      (m) => {
        pagesApi = m;
        arrived();
      },
      () => {
        pagesApi = null;
        arrived();
      },
    );
    return null;
  }
  held?.deck.stop();
  const deck = pagesApi.openDeck(`${base}/`, arrived, ...(DRAWN[place] ?? []));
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

/** An item's open deck and the link it is read through. @param {Place} place @param {string} id */
export const readerOf = (place, id) => decks.get(`${place}:${id}`);

/** The page `n` (1-based) of an item's open deck, for the swipe's neighbour. @param {Place} place @param {string} id @param {number} n */
export const shotAt = (place, id, n) => readerOf(place, id)?.deck.shot(n);

/** Frees an item's pages in a row but those from `from` to `to` (1-based). @param {Place} place @param {string} id @param {number} from @param {number} to */
export const keepPages = (place, id, from, to) => readerOf(place, id)?.deck.keep(from, to);

/**
 * The page `n` (1-based) of an item in a row of its pages, once drawn; until then `repaint` runs when it may be.
 * @param {Item} it @param {number} n @param {"rail" | "scroll"} place @param {() => void} repaint
 */
export function pageIn(it, n, place, repaint) {
  const shot = deckOf(it, place, repaint)?.shot(n);
  if (!shot?.ready && !shot?.failed) waiting.add(repaint);
  return shot?.ready ? shot.node : null;
}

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

/** @param {Item} it @param {1 | -1} d @param {boolean} off @param {boolean} large */
function flipHalf(it, d, off, large) {
  const [back, on] = it.glyph === "deck" ? [V.prevSlide, V.nextSlide] : [V.prevPage, V.nextPage];
  const label = d < 0 ? back : on;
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
 * The page's upper or lower tenth, over the halves: beside a column of thumbnails a press there goes up or down as they do
 * (library-large.css shows it there alone). The mouse's and the finger's: a key has its arrows.
 * @param {Item} it @param {1 | -1} d @param {boolean} off
 */
function flipEdge(it, d, off) {
  const [back, on] = it.glyph === "deck" ? [V.prevSlide, V.nextSlide] : [V.prevPage, V.nextPage];
  return el(
    "button",
    {
      class: `fm-updown ${d < 0 ? "up" : "down"}`,
      type: "button",
      tabindex: "-1",
      "aria-hidden": "true",
      "data-act": "large-flip",
      "data-arg": d < 0 ? "up" : "down",
      title: C.tip(d < 0 ? back : on, d < 0 ? "↑" : "↓"),
      ...(off ? { disabled: "" } : {}),
    },
    [el("span", { class: "glass" }, [icon(CORE["chevron-up"], true)])],
  );
}

/**
 * The rendition's page `n` (0-based) as the box holds it: the page, or its loader while it is read, with the halves that
 * turn a deck.
 * @param {Item} it @param {number} n @param {boolean} large @param {boolean} first show page 1 alone
 * @param {() => void} repaint @returns {Node[]}
 */
function pagesBox(it, n, large, first, repaint) {
  // No reader: the file's tile, as a player that did not load leaves a link's.
  if (pagesApi === null && !it.from) return [bigTile(it)];
  const deck = deckOf(it, large ? "large" : "pane", repaint);
  const shot = deck?.shot(n + 1);
  // The pages either side are read while this one is looked at, so a step rarely waits.
  if (shot?.ready && n > 0) deck?.shot(n);
  if (shot?.ready && n + 1 < it.pages) deck?.shot(n + 2);
  if (!shot?.ready && !shot?.failed) waiting.add(repaint);
  // The box takes the page's shape once the canvas is in it.
  else if (shot?.ready) queueMicrotask(() => shape(shot.node, shot.node.width, shot.node.height));
  // On its way to the stage from the pages scrolled, it is there at its size already.
  const scrolled = large && !shot?.ready && !shot?.failed && readerOf("scroll", it.id)?.deck.shot(n + 1);
  const face = shot?.ready
    ? shot.node
    : scrolled && scrolled.ready
      ? copyOf(scrolled.node)
      : shot?.failed
        ? (deck?.lost?.(n + 1) ?? el("p", { class: "small" }, [V.textFailed]))
        : loader(it.name, n === 0 ? it.thumb : null);
  // The large view turns a document as it does a deck.
  if (first || it.pages < 2 || !(large || it.glyph === "deck")) return [face];
  const count = el("p", { class: "count-pill glass" }, [large ? "" : pageCount(n, it.pages)]);
  return [
    face,
    flipHalf(it, -1, n === 0, large),
    flipHalf(it, 1, n === it.pages - 1, large),
    ...(large ? [flipEdge(it, -1, n === 0), flipEdge(it, 1, n === it.pages - 1)] : [count]),
  ];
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
  endFlips(box, n === 0, n === it.pages - 1);
  const count = box.querySelector(".count-pill");
  if (count && !large) count.textContent = pageCount(n, it.pages);
}

/**
 * Turns the arrows off where there is no page on their side. A button turned off takes no key and hands none on, so the focus
 * goes to the other one first and the arrow keys go on working. @param {Element} box @param {boolean} first @param {boolean} last
 */
export function endFlips(box, first, last) {
  const [prev, next] = ["prev", "next"].map(
    (side) => /** @type {HTMLButtonElement | null} */ (box.querySelector(`.fm-flip.${side}`)),
  );
  if (!first) prev?.removeAttribute("disabled");
  if (!last) next?.removeAttribute("disabled");
  if (first && !last && document.activeElement === prev) next?.focus({ preventScroll: true });
  if (last && !first && document.activeElement === next) prev?.focus({ preventScroll: true });
  prev?.toggleAttribute("disabled", first);
  box.querySelector(".fm-updown.up")?.toggleAttribute("disabled", first);
  box.querySelector(".fm-updown.down")?.toggleAttribute("disabled", last);
  next?.toggleAttribute("disabled", last);
}

/** The links of films that come by a reader of their own; null: there is none. @type {WeakMap<Item, string | null>} */
const reels = new WeakMap();
/** @param {Item} it @param {() => void} repaint @returns {string | null} null too while it is asked for */
function reelOf(it, repaint) {
  const known = reels.get(it);
  if (known !== undefined || !it.film) return known ?? null;
  reels.set(it, null);
  void it.film().then((url) => {
    reels.set(it, url);
    if (url) repaint();
  });
  return null;
}

/** A film: it waits for a press on Play, and is heard then. @param {string[]} urls */
function filmNode(urls) {
  const video = el(
    "video",
    { controls: "", playsinline: "", preload: "metadata" },
    // From a moment in: an iPhone draws no picture of one that has not started.
    urls.map((src) => el("source", { src: `${src}#t=0.001` })),
  );
  video.addEventListener("loadedmetadata", () => shape(video, video.videoWidth, video.videoHeight), { once: true });
  return video;
}

/** A file's picture or film in the box. @param {Item} it @param {boolean} large @param {() => void} repaint @returns {Node[]} */
function inline(it, large, repaint) {
  const src = sourceOf(it);
  const base = baseOf(it, src.asset, repaint);
  if (!base) return [loader(it.name, it.thumb)];
  const url = (/** @type {string} */ rel) => (rel ? `${base}/${rel}` : base);
  if (src.show === "video") return [filmNode(src.rels.map(url))];
  const img = el("img", { src: url(src.rels[0] ?? ""), alt: "" });
  img.addEventListener("load", () => shape(img, img.naturalWidth, img.naturalHeight), { once: true });
  // The browser's own broken picture says nothing; the file's tile does, as for a link.
  img.addEventListener("error", () => img.replaceWith(bigTile(it)), { once: true });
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
export function boxMedia(it, { large = false, sheet = false, slide = 0, repaint }) {
  // Converting or uploading: the row's ring, large; an upload's fill comes from `sent` (paintUp), in place.
  if (it.status === "converting" || it.status === "uploading")
    return [
      el("div", { class: `fm-big fm-k fm-k-${it.palette}` }, [
        el(
          "span",
          {
            class: "thumb fm-k fm-conv",
            role: "img",
            ...(it.status === "converting"
              ? { "aria-label": F.converting }
              : { "aria-label": F.uploading, "data-up": it.id }),
          },
          // Before the first of an upload is sent the phone's ring holds its kind's glyph (choose.css).
          it.status === "converting" ? ring(it.progress) : [...ring(0), /** @type {Node} */ (kindTile(it).firstChild)],
        ),
      ]),
    ];
  if (it.status === "failed") return [el("div", { class: "fm-big" }, [failedTile("thumb", F.failed)])];
  if (isLink(it)) return linkMedia(it, large, repaint);
  // In Trash the server gives out nothing of a file.
  if (it.days) return [bigTile(it)];
  if (it.text) return [textPage(it, it.text, repaint)];
  const reel = large ? reelOf(it, repaint) : null;
  if (reel) {
    const video = filmNode([reel]);
    // It cannot be played here, or its link has run out: its picture then.
    video.lastElementChild?.addEventListener("error", () => {
      reels.set(it, null);
      repaint();
    });
    return [video];
  }
  // Its own reader has it whole, a photo as one page.
  if (it.from) return pagesBox(it, slide, large, sheet, repaint);
  const { show, asset } = sourceOf(it);
  // Only the large view runs it; the pane and the sheet show its tile.
  if (show === "module") return [large ? moduleBox(it) : bigTile(it)];
  const refused = bases.get(`${it.id}:${asset}`);
  if (refused?.base === "" && refused.exp > Date.now()) return [bigTile(it)];
  // A document is a column of pages in a wide pane; here its first only, still. A deck turns.
  if (show === "pages")
    return pagesBox(it, Math.min(slide, it.pages - 1), large, sheet && it.glyph !== "deck", repaint);
  if (show === "text") {
    if (sheet) return [bigTile(it)];
    const base = baseOf(it, "original", repaint);
    return base ? [textPage(it, () => textOf(it, base), repaint)] : [loader(it.name, it.thumb)];
  }
  return show === "none" ? [bigTile(it)] : inline(it, large, repaint);
}
