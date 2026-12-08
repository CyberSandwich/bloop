// File names: the type a name declares, and the name segment of a /f/ link.
// The segment is cosmetic: the server ignores it, but it is the file name PowerPoint
// and the browser show and write into shortcuts, and it sits inside the 256-character Office URI.
// ASCII letters, digits and single hyphens only: no character the URI rules ban, no percent-encoding
// to inflate the length, no ".." possible.
/** @import {FileType} from "../../../src/shared/protocol.ts" */
import { EXTS, isFormat } from "./formats.js";

/** Longest base name, before the extension. */
export const MAX_BASE = 60;

const EXTENSION = new RegExp(`\\.(${EXTS.join("|")})$`, "i");

/** @param {string} name @returns {FileType | null} the format table's type for the name's extension */
export const typeOfName = (name) => {
  const ext = EXTENSION.exec(name)?.[1]?.toLowerCase() ?? "";
  return isFormat(ext) ? ext : null;
};

/**
 * @param {string} name a display name, with or without its file type's extension
 * @param {number} [max] longest base name
 * @returns {string} 1 to `max` characters of [A-Za-z0-9-], never starting or ending with a hyphen
 */
export function slugBase(name, max = MAX_BASE) {
  const stem = name.replace(EXTENSION, "");
  const ascii = stem
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii.slice(0, Math.max(1, max)).replace(/-+$/, "") || "file";
}

/**
 * @param {string} name display name
 * @param {FileType} ext
 * @param {number} [max] longest base name
 * @returns {string} `<slug>.<ext>`
 */
export const linkFileName = (name, ext, max = MAX_BASE) => `${slugBase(name, max)}.${ext}`;
