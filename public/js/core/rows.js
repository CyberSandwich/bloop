// One item row's face, the sidebar's and the session list's (design.md section 6): thumbnail or tile, name, meta line;
// and the file row the library and the phone's chooser share (fileRow), its tick box over its picture.
/** @import {Item} from "../../../src/shared/protocol.ts" */
import { splitName } from "../shared/formats.js";
import { fadeIn } from "./fade-in.js";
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

/**
 * The file row (components.css, the file row), the library's and the phone's: the picture slot (`pic`, its attributes:
 * the library's is the row's checkbox) showing `picture` under the tick box, then the name (head and tail, for the middle
 * ellipsis) over `line`. `lead` comes first (an indent, a loader under the face), `end` after the words (columns, a more
 * button, a row's own tools). A row that cannot be ticked (`tick` false: still sending, refused) has no box.
 * @param {{tag?: "div" | "label", attrs?: Record<string, string>, cls?: (string | false)[], lead?: Node[],
 *   pic?: Record<string, string>, picture: Node[], name: string, line: Node | null, end?: Node[], tick?: boolean}} o
 */
export function fileRow({
  tag = "div",
  attrs = {},
  cls = [],
  lead = [],
  pic = {},
  picture,
  name,
  line,
  end = [],
  tick = true,
}) {
  const [head, tail] = splitName(name);
  return el(tag, { ...attrs, class: ["row fm-row", ...cls].filter(Boolean).join(" ") }, [
    ...lead,
    el("span", { ...pic, class: "fm-pic" }, [
      ...picture,
      ...(tick ? [el("span", { class: "fm-box" }, [icon(ICONS.check)])] : []),
    ]),
    el("span", { class: "row-text" }, [
      el("span", { class: "row-name fm-name" }, [
        el("span", { class: "head" }, [head]),
        el("span", { class: "tail" }, [el("bdi", { dir: "ltr" }, [tail])]),
      ]),
      ...(line ? [line] : []),
    ]),
    ...end,
  ]);
}

/**
 * A row shaped as a file's with a glyph in an outlined tile and no tick: Add Files (an empty folder's, the phone's list's
 * last), a load that failed, no matches.
 * @param {{tag: "div" | "button" | "p", attrs: Record<string, string>, glyph: Element, label: string, line?: string, lead?: Node[]}} o
 */
export const stubRow = ({ tag, attrs, glyph, label, line, lead = [] }) =>
  el(tag, { ...attrs, class: "row fm-add" }, [
    ...lead,
    el("span", { class: "fm-pic" }, [el("span", { class: "thumb fm-add-tile" }, [glyph])]),
    el("span", { class: "row-text" }, [
      el("span", { class: "row-name fm-name" }, [label]),
      ...(line ? [el("span", { class: "small" }, [line])] : []),
    ]),
  ]);

/**
 * A run of selected (or sending) file rows reads as one block: each row is told whether the row above and the row
 * below are in its run, in the order the rows stand on screen.
 * @param {Element[]} rows
 */
export function joinRuns(rows) {
  const run = (/** @type {Element | undefined} */ r) =>
    r?.classList.contains("is-sel") ? "sel" : r?.classList.contains("upload") ? "up" : "";
  rows.forEach((r, i) => {
    const k = run(r);
    r.classList.toggle("is-join-up", !!k && run(rows[i - 1]) === k);
    r.classList.toggle("is-join-down", !!k && run(rows[i + 1]) === k);
  });
}

/** A 40 px tile holding the type glyph. @param {import("../types.js").IconPart[]} parts */
export const tile = (parts) => el("span", { class: "thumb" }, [icon(parts)]);

/**
 * The 40 px picture of an item, or its glyph tile when it has none or it fails to load: never a broken-image box.
 * @param {import("../types.js").IconPart[]} parts the glyph @param {string | null} src a same-origin picture
 * @param {boolean} [fit] a page shown whole (contained) rather than a photo filling the tile (cover)
 */
function thumb(parts, src, fit = false) {
  if (!src) return tile(parts);
  const pic = el("img", { class: `thumb${fit ? " fit" : ""}`, src, alt: "" });
  pic.addEventListener("error", () => pic.replaceWith(tile(parts)), { once: true });
  return fadeIn(pic);
}

/**
 * The row's face from its parts: the tile, then the name (head and tail, for the middle ellipsis) over line 2.
 * @param {Node | null} pic none on a row of text alone @param {[string, string]} name @param {Node | null} line
 * @returns {Node[]}
 */
const rowBody = (pic, [head, tail], line) => [
  ...(pic ? [pic] : []),
  el("span", { class: "row-text" }, [
    el("span", { class: "row-name" }, [el("span", { class: "head" }, [head]), el("span", { class: "tail" }, [tail])]),
    ...(line ? [line] : []),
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
