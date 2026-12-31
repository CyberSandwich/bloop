// The file manager's glyphs: a name in a set of icon parts drawn as an svg (a kind's tile is core/tiles.js's).
import { ICONS } from "../core/icons.js";
import { icon } from "../core/svg.js";
import { LIBRARY_ICONS } from "./icons.js";

/** @import {IconPart} from "../types.js" */

/** What the list draws; a region with glyphs of its own adds them to this. */
export const GLYPHS = { ...ICONS, ...LIBRARY_ICONS };

/**
 * A drawer of glyphs from `set`: an unknown name draws the plain file. A chevron or arrow turns with the text direction.
 * @param {Record<string, IconPart[]>} set
 */
export const glyphsOf =
  (set) =>
  (/** @type {string} */ name, cls = "") => {
    const svg = icon(set[name] ?? ICONS.file, /chevron|arrow/.test(name));
    if (cls) svg.classList.add(cls);
    return svg;
  };

export const glyph = glyphsOf(GLYPHS);
