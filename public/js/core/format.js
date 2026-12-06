// Pure formatting shared by the pages.
/** @import {Item} from "../../../src/shared/protocol.ts" */

import { FORMATS } from "../shared/formats.js";
import { MINUTE_MS, sizeLabel } from "../shared/units.js";
import { ICONS } from "./icons.js";

/** @public TRANSITIONAL: length.js and screen.js take `clockLabel` from shared/date.js, then this goes. */
export { clockLabel as clock } from "../shared/date.js";

/** The pairing code in a QR link's query string (`?c=K7MQ9X`), or null. @param {string} search */
export const codeFromSearch = (search) => new URLSearchParams(search).get("c");

/**
 * The "10 min ago" part of "Edited 10 min ago": digits and tight units.
 * @param {number} now
 * @param {number} then
 */
export function ago(now, then) {
  const min = Math.max(0, Math.floor((now - then) / MINUTE_MS));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

/**
 * Splits a long file name so CSS can ellipsize the head and keep the tail (the end and extension).
 * @param {string} name
 * @returns {[string, string]}
 */
export function splitName(name) {
  const keep = 10;
  return name.length > keep + 6 ? [name.slice(0, -keep), name.slice(-keep)] : [name, ""];
}

/** Spoken form for the QR label: "K 7 M, Q 9 X". @param {string} code */
function spelled(code) {
  const chars = [...code];
  return `${chars.slice(0, 3).join(" ")}, ${chars.slice(3).join(" ")}`;
}

/**
 * The label design.md section 10 requires on the QR image.
 * @param {string} code
 * @param {string} host
 */
export const qrLabel = (code, host) =>
  `QR code, scan with your phone, or enter the code ${spelled(code)} at ${host} slash code`;

/** "1:05", "11:59:57": the time left, never negative. @param {number} ms */
export function countdown(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = String(Math.floor(s / 60) % 60);
  return `${h ? `${h}:${m.padStart(2, "0")}` : m}:${String(s % 60).padStart(2, "0")}`;
}

/** The host a link card and a row name ("vevox.com"); "" for a URL that does not parse. @param {string} url */
export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * A row's second line: the kind, then the size when the item has bytes, then the date only when the source gave one.
 * A link reads "Link" and its host.
 * @param {Item} item
 * @param {string | null} [date] "Edited 10 min ago"
 */
export function itemLine(item, date = null) {
  const parts =
    item.kind === "link"
      ? ["Link", hostOf(item.url)]
      : [FORMATS[item.type].label, item.size === null ? "" : sizeLabel(item.size), date ?? ""];
  return parts.filter(Boolean).join(" · ");
}

/** A row's name: a link's title, a file's name. @param {Item} item */
export const itemName = (item) => (item.kind === "link" ? item.title : item.name);

/** @param {Item} item */
export const isVideo = (item) => item.kind === "file" && FORMATS[item.type].glyph === "video";

/** A sheet has no glyph of its own in icons.js (the library's file-spreadsheet is in library/glyphs.js). */
const ICON_OF_GLYPH = {
  deck: ICONS.presentation,
  document: ICONS["file-text"],
  sheet: ICONS["file-text"],
  image: ICONS.image,
  video: ICONS.film,
};

/** The type tile's glyph by the format's glyph, a link's own. @param {Item} item */
export const itemIcon = (item) => (item.kind === "link" ? ICONS.link : ICON_OF_GLYPH[FORMATS[item.type].glyph]);
