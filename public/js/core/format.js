// Pure formatting shared by the pages.
/** @import {Item} from "../../../src/shared/protocol.ts" */

import { HELD, UNPREPARED } from "../shared/errors.js";
import { FORMATS } from "../shared/formats.js";
import { sizeLabel } from "../shared/units.js";
import { ICONS } from "./icons.js";

export { itemName } from "./item-name.js";

/** The host a link card and a row name, "www." included; "" for a URL that does not parse. @param {string} url */
export function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/**
 * A row's second line: the kind, then the size when the item has bytes, then the date only when the source gave one.
 * A link reads "Link" and its host. A kind this page does not know has only a title: a room's page can be weeks older
 * than the server.
 * @param {Item} item
 * @param {string | null} [date] "10 min ago"
 */
export function itemLine(item, date = null) {
  if (item.kind === "module") return FORMATS.bloop.label;
  if (item.kind !== "file" && item.kind !== "link") return "Not Available";
  const parts =
    item.kind === "link"
      ? ["Link", hostOf(item.url)]
      : [
          FORMATS[item.type].label,
          item.size === null ? "" : sizeLabel(item.size),
          date ?? "",
          item.held === "failed" ? UNPREPARED : item.held ? HELD : "",
        ];
  return parts.filter(Boolean).join(" · ");
}

/** @param {Item} item */
export const isVideo = (item) => item.kind === "file" && FORMATS[item.type].glyph === "video";

/** A sheet has no glyph of its own in icons.js. */
const ICON_OF_GLYPH = {
  deck: ICONS.presentation,
  document: ICONS["file-text"],
  sheet: ICONS["file-text"],
  image: ICONS.image,
  video: ICONS.film,
};

/** The type tile's glyph by the format's glyph, a link's own, a plain sheet for a kind not known. @param {Item} item */
export const itemIcon = (item) =>
  item.kind === "file" ? ICON_OF_GLYPH[FORMATS[item.type].glyph] : item.kind === "link" ? ICONS.link : ICONS.file;
