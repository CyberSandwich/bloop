// What the file manager lists a file under and how its tile is colored, by extension.
import { FORMATS, isFormat } from "../shared/formats.js";

/** @import {Glyph} from "../shared/formats.js" */

/** The type and the tile colors of each glyph (a link or a folder is no format: its caller names its own). @type {Record<Glyph, [group: string, palette: string]>} */
const TILE = {
  deck: ["presentations", "pptx"],
  document: ["documents", "docx"],
  sheet: ["spreadsheets", "xlsx"],
  image: ["images", "image"],
  video: ["videos", "video"],
};
/** @param {string} ext @returns {[group: string, palette: string]} */
const tile = (ext) =>
  ext === "bloop" ? ["modules", "module"] : isFormat(ext) ? TILE[FORMATS[ext].glyph] : ["other", "any"];

/** The type a lower-case extension lists under; any other is "other". @param {string} ext */
export const group = (ext) => tile(ext)[0];

/** The tile colors an extension takes, named by the file it is best known for; "any" when the table does not name it. @param {string} ext */
export const palette = (ext) => (ext === "pdf" ? "pdf" : tile(ext)[1]);
