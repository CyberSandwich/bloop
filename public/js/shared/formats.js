// The one format table, for the Worker and the pages: one row per extension the library accepts. pptm is not one
// (macros). A type the table does not name is not a file bloop takes, lists or serves.

/**
 * @typedef {"zip" | "cfb" | "pdf" | "rtf" | "jpg" | "png" | "gif" | "webp" | "heic" | "mp4" | "mov" | "webm"} Family
 *   what the first bytes must show (guest-drop's signature check); text and a module have none
 * @typedef {"deck" | "doc" | "sheet" | "pdf" | "video" | "image" | "text" | "module"} ConvertKind the converter's job kind; none runs for a module
 * @typedef {"native" | "pages" | "image" | "video" | "module"} Present how a screen shows it: the original itself, the
 *   rendition's pages, its 1920 JPEG or its encode, or a module run from the file
 * @typedef {"inline" | "pages"} Tier what the preview shows once it can: the file in the browser, or the rendition's pages
 * @typedef {"deck" | "document" | "sheet" | "image" | "video"} Glyph the row's glyph
 * @typedef {{family: Family | null, label: string, glyph: Glyph, kind: ConvertKind, present: Present, tier: Tier,
 *   mime: string}} Format
 */

const OOXML = "application/vnd.openxmlformats-officedocument";
const ODF = "application/vnd.oasis.opendocument";

export const FORMATS = Object.freeze(
  /** @satisfies {Record<string, Format>} */ ({
    pptx: {
      family: "zip",
      label: "PowerPoint slides",
      glyph: "deck",
      kind: "deck",
      present: "native",
      tier: "pages",
      mime: `${OOXML}.presentationml.presentation`,
    },
    ppsx: {
      family: "zip",
      label: "PowerPoint slides",
      glyph: "deck",
      kind: "deck",
      present: "pages",
      tier: "pages",
      mime: `${OOXML}.presentationml.slideshow`,
    },
    ppt: {
      family: "cfb",
      label: "PowerPoint slides",
      glyph: "deck",
      kind: "deck",
      present: "pages",
      tier: "pages",
      mime: "application/vnd.ms-powerpoint",
    },
    pps: {
      family: "cfb",
      label: "PowerPoint slides",
      glyph: "deck",
      kind: "deck",
      present: "pages",
      tier: "pages",
      mime: "application/vnd.ms-powerpoint",
    },
    odp: {
      family: "zip",
      label: "OpenDocument slides",
      glyph: "deck",
      kind: "deck",
      present: "pages",
      tier: "pages",
      mime: `${ODF}.presentation`,
    },
    pdf: {
      family: "pdf",
      label: "PDF",
      glyph: "document",
      kind: "pdf",
      present: "native",
      tier: "pages",
      mime: "application/pdf",
    },
    docx: {
      family: "zip",
      label: "Word document",
      glyph: "document",
      kind: "doc",
      present: "pages",
      tier: "pages",
      mime: `${OOXML}.wordprocessingml.document`,
    },
    doc: {
      family: "cfb",
      label: "Word document",
      glyph: "document",
      kind: "doc",
      present: "pages",
      tier: "pages",
      mime: "application/msword",
    },
    odt: {
      family: "zip",
      label: "OpenDocument text",
      glyph: "document",
      kind: "doc",
      present: "pages",
      tier: "pages",
      mime: `${ODF}.text`,
    },
    rtf: {
      family: "rtf",
      label: "Rich Text document",
      glyph: "document",
      kind: "doc",
      present: "pages",
      tier: "pages",
      mime: "application/rtf",
    },
    txt: {
      family: null,
      label: "Text",
      glyph: "document",
      kind: "text",
      present: "pages",
      tier: "inline",
      mime: "text/plain; charset=utf-8",
    },
    md: {
      family: null,
      label: "Markdown",
      glyph: "document",
      kind: "text",
      present: "pages",
      tier: "inline",
      mime: "text/markdown; charset=utf-8",
    },
    xlsx: {
      family: "zip",
      label: "Excel spreadsheet",
      glyph: "sheet",
      kind: "sheet",
      present: "pages",
      tier: "pages",
      mime: `${OOXML}.spreadsheetml.sheet`,
    },
    xls: {
      family: "cfb",
      label: "Excel spreadsheet",
      glyph: "sheet",
      kind: "sheet",
      present: "pages",
      tier: "pages",
      mime: "application/vnd.ms-excel",
    },
    ods: {
      family: "zip",
      label: "OpenDocument spreadsheet",
      glyph: "sheet",
      kind: "sheet",
      present: "pages",
      tier: "pages",
      mime: `${ODF}.spreadsheet`,
    },
    csv: {
      family: null,
      label: "CSV spreadsheet",
      glyph: "sheet",
      kind: "text",
      present: "pages",
      tier: "inline",
      mime: "text/csv; charset=utf-8",
    },
    jpg: {
      family: "jpg",
      label: "JPEG picture",
      glyph: "image",
      kind: "image",
      present: "native",
      tier: "inline",
      mime: "image/jpeg",
    },
    jpeg: {
      family: "jpg",
      label: "JPEG picture",
      glyph: "image",
      kind: "image",
      present: "native",
      tier: "inline",
      mime: "image/jpeg",
    },
    png: {
      family: "png",
      label: "PNG picture",
      glyph: "image",
      kind: "image",
      present: "native",
      tier: "inline",
      mime: "image/png",
    },
    gif: {
      family: "gif",
      label: "GIF picture",
      glyph: "image",
      kind: "image",
      present: "image",
      tier: "inline",
      mime: "image/gif",
    },
    webp: {
      family: "webp",
      label: "WebP picture",
      glyph: "image",
      kind: "image",
      present: "image",
      tier: "inline",
      mime: "image/webp",
    },
    heic: {
      family: "heic",
      label: "HEIC picture",
      glyph: "image",
      kind: "image",
      present: "image",
      tier: "inline",
      mime: "image/heic",
    },
    heif: {
      family: "heic",
      label: "HEIF picture",
      glyph: "image",
      kind: "image",
      present: "image",
      tier: "inline",
      mime: "image/heif",
    },
    // A .mov is served as MP4: the bytes decide nothing about the served type.
    mp4: {
      family: "mp4",
      label: "MP4 video",
      glyph: "video",
      kind: "video",
      present: "native",
      tier: "inline",
      mime: "video/mp4",
    },
    mov: {
      family: "mov",
      label: "QuickTime video",
      glyph: "video",
      kind: "video",
      present: "native",
      tier: "inline",
      mime: "video/mp4",
    },
    m4v: {
      family: "mp4",
      label: "MPEG-4 video",
      glyph: "video",
      kind: "video",
      present: "video",
      tier: "inline",
      mime: "video/mp4",
    },
    webm: {
      family: "webm",
      label: "WebM video",
      glyph: "video",
      kind: "video",
      present: "video",
      tier: "inline",
      mime: "video/webm",
    },
    // A module: a small JSON file that modules/game.js reads. The owner's own only, never one added in a session.
    bloop: {
      family: null,
      label: "Module",
      glyph: "document",
      kind: "module",
      present: "module",
      tier: "inline",
      mime: "application/json",
    },
  }),
);

/** @typedef {keyof typeof FORMATS} Ext */

/** What a person reads for a kind of file, on every page; the program's name (`label`) may stand beside it. */
export const KIND_WORDS = Object.freeze(
  /** @satisfies {Record<ConvertKind, string>} */ ({
    deck: "Slides",
    doc: "Document",
    text: "Document",
    sheet: "Spreadsheet",
    pdf: "PDF",
    image: "Picture",
    video: "Video",
    module: "Module",
  }),
);

/** Own keys only, so a stored ext such as `constructor` names no format. @param {string} ext @returns {ext is Ext} */
export const isFormat = (ext) => Object.hasOwn(FORMATS, ext);
/** A file read as text, Markdown and csv too. @param {string} ext */
export const isText = (ext) => isFormat(ext) && FORMATS[ext].kind === "text";
/** A module file: run from its own rules, never converted, sent by a phone or shown in public. @param {string} ext */
export const isModule = (ext) => isFormat(ext) && FORMATS[ext].kind === "module";

/** The glyph ("image", "video", ...) the extension's format draws with; null for an extension that names none. @param {string} ext */
export const glyphOf = (ext) => (isFormat(ext) ? FORMATS[ext].glyph : null);

/** @type {readonly Ext[]} */
export const EXTS = /** @type {Ext[]} */ (Object.keys(FORMATS));

/** Whether a screen shows the original itself, so nothing has to finish converting first. @param {Ext} ext */
export const isNative = (ext) => FORMATS[ext].present === "native";

/**
 * Whether a screen can show the file now: a native one as it is, any other once its conversion is done. A deck is native
 * to PowerPoint alone, so the phone lists it before that, marked while its slides are being made.
 * @param {Ext} ext @param {boolean} converted its conversion finished
 */
export const presentable = (ext, converted) => converted || (isNative(ext) && FORMATS[ext].kind !== "deck");

/**
 * What the preview shows now: the file inline, the rendition's pages, or only the thumbnail while what it needs is
 * still converting. An inline preview reads the original for a native or text file and the rendition otherwise.
 * @param {Ext} ext @param {boolean} converted @returns {Tier | "thumb-only"}
 */
export function previewTier(ext, converted) {
  const { tier, present } = FORMATS[ext];
  const fromRendition = tier === "pages" || present === "image" || present === "video";
  return fromRendition && !converted ? "thumb-only" : tier;
}

/**
 * A name's stem and its extension with the dot; none for an ending no format has (a link's `nhs.uk`).
 * @param {string} name
 * @returns {[string, string]}
 */
export function splitExt(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0 && isFormat(name.slice(dot + 1).toLowerCase()) ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}
