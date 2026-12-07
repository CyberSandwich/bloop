// One item row's face, the sidebar's and the phone list's (design.md section 6): thumbnail or tile, name, meta line.
/** @import {Item} from "../../../src/shared/protocol.ts" */
import { splitName } from "../shared/formats.js";
import { itemIcon, itemLine, itemName } from "./format.js";
import { ICONS } from "./icons.js";
import { el, icon } from "./ui.js";

/** https only (LINK-01): the server allows nothing else, and the page checks again before it makes a link. */
export const linkTo = (
  /** @type {string} */ url,
  /** @type {Record<string, string>} */ attrs,
  /** @type {(Node | string)[]} */ kids,
) =>
  url.startsWith("https://")
    ? el("a", { ...attrs, href: url, target: "_blank", rel: "noopener noreferrer" }, kids)
    : el("span", attrs, kids);

/** A link's row, the sidebar's and the phone's: it opens a new tab, never the stage. @param {Node[]} face */
export const linkRow = (/** @type {string} */ url, /** @type {string} */ cls, face) =>
  linkTo(url, { class: cls }, [...face, icon(ICONS["arrow-up-right"], true), el("span", { class: "sr" }, ["New Tab"])]);

/** The index of the row that carries the rule above the links (components.css `.split`): the first link, when only files come before it; else -1. @param {readonly Item[]} items */
export const splitAt = (items) => {
  const i = items.findIndex((item) => item.kind === "link");
  return i > 0 && items.slice(0, i).every((item) => item.kind === "file") ? i : -1;
};

/** The check a ticked row shows, inside the row (components.css `.tick`). */
export const tickMark = () => el("span", { class: "tick" }, [icon(ICONS.check)]);

/**
 * The tick beside a row, never inside its button: a 44 target over a ring that fills with a check once ticked.
 * @param {string} name the accessible name @param {boolean} checked @param {Record<string, string>} [attrs] on the input
 */
export const tickBox = (name, checked, attrs = {}) =>
  el("label", { class: "tick-box" }, [
    el("input", { type: "checkbox", "aria-label": name, ...(checked ? { checked: "" } : {}), ...attrs }),
    icon(ICONS.check),
  ]);

/**
 * The More button beside a row: it opens that row's menu (core/menu.js).
 * @param {string} name the accessible name @param {Record<string, string>} [attrs]
 */
export const moreButton = (name, attrs = {}) =>
  el("button", { class: "row-more", type: "button", "aria-haspopup": "menu", "aria-label": name, ...attrs }, [
    icon(ICONS.ellipsis),
  ]);

/** A 40 px tile holding the type glyph. @param {import("../types.js").IconPart[]} parts */
export const tile = (parts) => el("span", { class: "thumb" }, [icon(parts)]);

/**
 * The 40 px picture of an item, or its glyph tile when it has none or it fails to load: never a broken-image box.
 * @param {import("../types.js").IconPart[]} parts the glyph @param {string | null} src a same-origin picture
 * @param {boolean} [fit] a page shown whole (contained) rather than a photo filling the tile (cover)
 */
export function thumb(parts, src, fit = false) {
  if (!src) return tile(parts);
  const pic = el("img", { class: `thumb${fit ? " fit" : ""}`, src, alt: "" });
  pic.addEventListener("error", () => pic.replaceWith(tile(parts)), { once: true });
  return pic;
}

/**
 * The row's face from its parts: the tile, then the name (head and tail, for the middle ellipsis) over line 2.
 * `cols` (kind, size) are cells beside the name that show only inside a `.row-cols` list from 1024 (components.css), where
 * line 2 leaves them out.
 * @param {Node | null} pic none on a row of text alone @param {[string, string]} name @param {Node | null} line @param {string[]} [cols]
 * @returns {Node[]}
 */
export const rowBody = (pic, [head, tail], line, cols = []) => [
  ...(pic ? [pic] : []),
  el("span", { class: "row-text" }, [
    el("span", { class: "row-name" }, [el("span", { class: "head" }, [head]), el("span", { class: "tail" }, [tail])]),
    ...(line ? [line] : []),
    ...cols.map((text) => el("span", { class: "row-col" }, [text])),
  ]),
];

/**
 * A row of text alone, the account and admin pages': the name over an optional line, then what ends it (a text action,
 * a chip).
 * @param {string} name @param {string} line @param {Node[]} [end]
 */
export const textRow = (name, line, end = []) =>
  el("div", { class: "row" }, [
    ...rowBody(null, splitName(name), line ? el("span", { class: "small" }, [line]) : null),
    ...end,
  ]);

/**
 * @param {Item} item
 * @param {string | null} src a same-origin picture, or null for the type tile
 * @param {string | null} [date]
 * @returns {Node[]}
 */
export function rowFace(item, src, date = null) {
  // A page is shown whole on the tile (contained); a photo or a link's preview fills it (cover).
  const fit = item.kind === "file" && (item.type === "pptx" || item.type === "pdf");
  return rowBody(
    thumb(itemIcon(item), src, fit),
    splitName(itemName(item)),
    el("span", { class: "small" }, [itemLine(item, date)]),
  );
}
