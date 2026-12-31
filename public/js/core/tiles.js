// A file row's picture, the library's and the phone's (files.css, the file row): the kind's own tile, the ring a
// file fills while it converts or sends, and a failed file's red tile.
/** @import {IconPart} from "../types.js" */

import { fadeIn } from "./fade-in.js";
import { ICONS } from "./icons.js";
import { moduleLook } from "./module-look.js";
import { svg } from "./svg.js";
import { el, icon } from "./ui.js";

/** The glyph each kind of file wears on its tile; a format the table has no glyph for wears the plain file. */
const KIND_GLYPH = /** @type {Record<string, IconPart[]>} */ ({
  deck: ICONS.presentation,
  document: ICONS["file-text"],
  sheet: ICONS.table,
  image: ICONS.image,
  video: ICONS.film,
  link: ICONS.link,
});

/** The kind's own tile: its glyph (a format's, core/kinds.js; a module's own) on its palette. @param {{glyph: string | null, palette: string, module?: string | undefined, name?: string}} it */
export const kindTile = (it) =>
  el("span", { class: `thumb fm-k fm-k-${it.palette}` }, [
    icon(it.palette === "module" ? moduleLook.icon(it.module, it.name) : (KIND_GLYPH[it.glyph ?? ""] ?? ICONS.file)),
  ]);

/** A page that makes pictures itself draws them here (core/own-thumbs.js): null for one it lost, undefined for an address. */
export const drawer = { draw: /** @type {(src: string) => HTMLElement | null | undefined} */ (() => undefined) };

/** The item's own picture, faded in once decoded, else (none, or it fails to load) the tile `tile` makes. @param {string | null} src @param {() => Element} tile */
export function pictureOr(src, tile) {
  const own = src && drawer.draw(src);
  if (!src || own === null) return tile();
  if (own) return own;
  const img = el("img", { class: "thumb", src, alt: "", loading: "lazy" });
  img.addEventListener("error", () => img.replaceWith(tile()), { once: true });
  return fadeIn(img);
}

/** The ring is drawn in a square of this many units, `inset` in from its edge, its corners `radius` round: the tile's (files.css --r-pic-share) less the inset. */
const RING = { box: 100, inset: 3, radius: 27, path: 100 };
const RING_SIDE = RING.box - 2 * RING.inset;
/** The rect's path starts at the end of its top-left corner; this shifts its start to the top's middle. */
const RING_OFF =
  -((RING_SIDE / 2 - RING.radius) / (4 * (RING_SIDE - 2 * RING.radius) + 2 * Math.PI * RING.radius)) * RING.path;

/** The ring's figure, a whole percent; none at 0. @param {number} p 0 to 1 */
const pctOf = (p) => (p > 0 ? `${Math.round(p * 100)}%` : "");

/** The ring's parts: fills clockwise from the top along the tile's own rounded edge, the percentage inside. @param {number} p 0 to 1 */
export function ring(p) {
  const side = String(RING_SIDE);
  const rect = svg("rect", {
    x: String(RING.inset),
    y: String(RING.inset),
    width: side,
    height: side,
    rx: String(RING.radius),
    pathLength: String(RING.path),
    "stroke-dasharray": `${p * RING.path} ${RING.path}`,
    "stroke-dashoffset": String(RING_OFF),
  });
  const box = `0 0 ${RING.box} ${RING.box}`;
  return [
    svg("svg", { class: `fm-ring${p <= 0 ? " is-out" : ""}`, viewBox: box, "aria-hidden": "true" }, [rect]),
    el("span", { class: "fm-ring-pct" }, [pctOf(p)]),
  ];
}

/** The ring as a row's tile, named by what it stands for (Preparing, Uploading). @param {number} p @param {string} label */
export const ringTile = (p, label) => el("span", { class: "thumb fm-conv", role: "img", "aria-label": label }, ring(p));

/** Moves a ring tile's fill and figure to `p` in place, so the fill glides there (its transition) and focus stays. @param {Element} tile @param {number} p */
export function setRing(tile, p) {
  tile.querySelector(".fm-ring")?.classList.toggle("is-out", p <= 0);
  tile.querySelector(".fm-ring rect")?.setAttribute("stroke-dasharray", `${p * RING.path} ${RING.path}`);
  const pct = tile.querySelector(".fm-ring-pct");
  if (pct) pct.textContent = pctOf(p);
}

/** A failed file's tile: a white warning triangle on solid red, never glass. @param {string} cls @param {string} label */
export const failedTile = (cls, label) =>
  el("span", { class: `${cls} fm-failed`, role: "img", "aria-label": label }, [icon(ICONS["triangle-alert"])]);
