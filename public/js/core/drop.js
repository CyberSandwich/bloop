// The one pre-flight of a picked or dropped file, before a byte moves: its type (the format table), then its size. The
// library's intake and the phone's Add a File both ask it; each adds its own caps (the quota, the session's places).
// The server checks again, and the bytes themselves (DROP-02).
import { glyphOf, isFormat } from "../shared/formats.js";
import { EXTENSION_TYPES } from "../shared/names.js";
import { MIB } from "../shared/units.js";

/** Not a type bloop stores: a HEIC is sent only as the JPEG this browser can make of it (design.md, Upload). */
export const HEIC = /\.(heic|heif)$/i;

/** What a guest may send: the types the stage route takes, and the stills the phone turns into JPEG. @type {ReadonlySet<string>} */
export const PHONE_EXTS = new Set([...Object.keys(EXTENSION_TYPES), "heic", "heif"]);

/** @param {string} name @returns {string} the extension, lower case, without its dot; "" for none */
export const extOf = (name) => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";

/** @param {number} bytes @returns {number} whole megabytes, rounded down, at least 1 */
export const wholeMB = (bytes) => Math.max(1, Math.floor(bytes / MIB));

/** @param {string} name @returns {"image" | "video" | null} the media the name's format is, null for any other */
export function mediaOf(name) {
  const glyph = glyphOf(extOf(name));
  return glyph === "image" || glyph === "video" ? glyph : null;
}

/**
 * What the phone does with a file before sending it, by its name; null for a type a guest may not send.
 * @param {string} name
 * @returns {"photo" | "video" | "file" | null}
 */
export function kindOf(name) {
  if (!PHONE_EXTS.has(extOf(name))) return null;
  const media = mediaOf(name);
  return media === "image" ? "photo" : (media ?? "file");
}

/**
 * @param {{name: string, size: number}} file
 * @param {object} limit
 * @param {number} limit.maxBytes
 * @param {ReadonlySet<string> | null} [limit.types] the extensions this surface takes; null: every format in the table
 * @returns {"type" | "empty" | "large" | null} why not, or null
 */
export function fileProblem(file, { maxBytes, types = null }) {
  const ext = extOf(file.name);
  if (!isFormat(ext) || (types && !types.has(ext))) return "type";
  if (file.size === 0) return "empty";
  return file.size > maxBytes ? "large" : null;
}
