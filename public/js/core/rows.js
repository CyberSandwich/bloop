// One item row's face, the sidebar's and the phone list's (design.md section 6): thumbnail or tile, name, meta line.
/** @import {Item} from "../../../src/shared/protocol.ts" */
import { itemIcon, itemLine, itemName, splitName } from "./format.js";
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

/** The index of the row that carries the rule above the links (app.css `.split`): the first link, when only files come before it; else -1. @param {readonly Item[]} items */
export const splitAt = (items) => {
  const i = items.findIndex((item) => item.kind === "link");
  return i > 0 && items.slice(0, i).every((item) => item.kind === "file") ? i : -1;
};

/** The check a ticked row shows (app.css `.tick`). */
export const tickMark = () => el("span", { class: "tick" }, [icon(ICONS.check)]);

/** A 40 px tile holding the type glyph. @param {import("../types.js").IconPart[]} parts */
export const tile = (parts) => el("span", { class: "thumb" }, [icon(parts)]);

/**
 * The row's face from its parts: the tile, then the name (head and tail, for the middle ellipsis) over line 2.
 * `cols` (kind, size) are cells beside the name that show only inside a `.row-cols` list from 1024 (app.css), where
 * line 2 leaves them out.
 * @param {Node} pic @param {[string, string]} name @param {Node} line @param {string[]} [cols]
 * @returns {Node[]}
 */
export const rowBody = (pic, [head, tail], line, cols = []) => [
  pic,
  el("span", { class: "row-text" }, [
    el("span", { class: "row-name" }, [el("span", { class: "head" }, [head]), el("span", { class: "tail" }, [tail])]),
    line,
    ...cols.map((text) => el("span", { class: "row-col" }, [text])),
  ]),
];

/**
 * @param {Item} item
 * @param {string | null} thumb a same-origin picture, or null for the type tile
 * @param {string | null} [date]
 * @returns {Node[]}
 */
export function rowFace(item, thumb, date = null) {
  // A page is shown whole on the tile (contained); a photo or a link's preview fills it (cover).
  const pic = thumb
    ? el("img", {
        class: `thumb${item.kind === "file" && (item.type === "pptx" || item.type === "pdf") ? " fit" : ""}`,
        src: thumb,
        alt: "",
      })
    : null;
  // A picture that fails to load gives way to the type tile.
  pic?.addEventListener("error", () => pic.replaceWith(tile(itemIcon(item))), { once: true });
  return rowBody(
    pic ?? tile(itemIcon(item)),
    splitName(itemName(item)),
    el("span", { class: "small" }, [itemLine(item, date)]),
  );
}
