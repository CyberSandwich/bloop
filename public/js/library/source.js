// What a file shows as, for the regions that show or save it (pane, info sheet, large view, Download, the menus). The
// links its bytes are read through are links.js.
/** @import {Item} from "./tree.js" */
import { FORMATS, isFormat, previewTier } from "../shared/formats.js";
import { isLink } from "./tree.js";

/**
 * Whether the 3840 rendition is asked for: the screen is wider than 1920 device pixels and the picture is known to be
 * (the conversion makes i/3840.jpg only then, so an unknown width never asks).
 * @param {Item} it
 */
function wants4k(it) {
  const { devicePixelRatio = 1, screen } = /** @type {any} */ (globalThis);
  return (it.info?.w ?? 0) > 1920 && devicePixelRatio * (screen?.width ?? 0) > 1920;
}

/**
 * What a file shows as: `pages` (the rendition's pages), `text`, `image` or `video` (the file itself), else `none`, which
 * the pane answers with the kind's tile. `asset` is what the mint is asked for and `rels` the names under its link, tried
 * in turn ("" for the link itself).
 * @typedef {{show: "pages" | "text" | "image" | "video" | "none", asset: "bundle" | "original", rels: string[]}} Source
 * @param {Item} it @returns {Source}
 */
export function sourceOf(it) {
  /** @type {Source} */
  const none = { show: "none", asset: "original", rels: [] };
  // A ready file is a converted one: the thumb-only tier (still preparing) never reaches here.
  if (it.isFolder || isLink(it) || it.status !== "ready" || !isFormat(it.ext)) return none;
  const { kind, present } = FORMATS[it.ext];
  if (previewTier(it.ext, true) === "pages") return it.pages > 0 ? { show: "pages", asset: "bundle", rels: [] } : none;
  if (kind === "text") return { show: "text", asset: "original", rels: [""] };
  // Every picture shows its rendition once it is made; one the browser shows as it is, its original until then.
  if (present === "image" || (kind === "image" && it.rendition))
    return { show: "image", asset: "bundle", rels: [...(wants4k(it) ? ["i/3840.jpg"] : []), "i/1920.jpg"] };
  if (present === "video") return { show: "video", asset: "bundle", rels: ["m/0.mp4", "m/720.mp4"] };
  return { show: kind === "video" ? "video" : "image", asset: "original", rels: [""] };
}

/** Whether Open shows it in the large view. @param {Item} it */
export const viewable = (it) => sourceOf(it).show !== "none";

/** Whether a file can be saved: all but a link (an address, no bytes) and one still uploading. @param {Item} it */
export const downloadable = (it) => !it.isFolder && !isLink(it) && it.status !== "uploading";
