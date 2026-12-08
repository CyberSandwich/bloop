// The file manager's glyphs: a name in a set of icon parts drawn as an svg, and the tile a kind of file wears.
import { ICONS } from "../core/icons.js";
import { el, icon } from "../core/ui.js";
import { FILES_ICONS } from "./files-icons.js";

/** @import {IconPart} from "../types.js" */
/** @import {Item} from "./tree.js" */

/** What the list draws; a region with glyphs of its own adds them to this. */
export const GLYPHS = { ...ICONS, ...FILES_ICONS };

/** The glyph each kind of file wears on its tile; a format the table has no glyph for wears the plain file. */
const KIND_GLYPH = {
  deck: "presentation",
  document: "file-text",
  sheet: "table",
  image: "image",
  video: "film",
  link: "link",
};

/**
 * A drawer of glyphs from `set`: an unknown name draws the plain file. A chevron or arrow turns with the text direction.
 * @param {Record<string, IconPart[]>} set
 */
export const glyphsOf =
  (set) =>
  (/** @type {string} */ name, cls = "") => {
    const svg = icon(set[name] ?? FILES_ICONS.file, /chevron|arrow/.test(name));
    if (cls) svg.classList.add(cls);
    return svg;
  };

export const glyph = glyphsOf(GLYPHS);

/** The kind's own tile: its glyph on its palette. @param {Item} it */
export const kindTile = (it) =>
  el("span", { class: `thumb fm-k fm-k-${it.palette}` }, [
    glyph(KIND_GLYPH[/** @type {keyof typeof KIND_GLYPH} */ (it.glyph ?? "")] ?? "file"),
  ]);
