// A published page as the Library's list reads it: the manifest's folders and items (src/shared/public/manifest.ts) in
// the shape of GET /api/library/tree, and where a visitor's browser gets each file's pictures. Pure but for the one read
// a picture's Download needs.
/** @import {PageManifest, FileManifest} from "../../../src/shared/public/manifest.ts" */
import { FORMATS, isFormat } from "../shared/formats.js";

/** What the data in a page's HTML holds. @typedef {Pick<PageManifest, "name" | "title" | "about" | "initials" | "color" | "picture" | "folders" | "items">} Published */
/** @typedef {Published["items"][number]} PublishedItem */
/** A file a visitor can open. @typedef {{copy: string, kind: string}} Copy */

/** The ending that says a kind, for what an older manifest or a file on its way does not name. @type {Record<string, string>} */
const ENDINGS = { deck: "pptx", doc: "docx", sheet: "xlsx", text: "txt", pdf: "pdf", image: "jpg" };

/** A day of the manifest as the list's time, the visitor's own midnight; 0 where it is not known. @param {string | undefined} at */
const timeOf = (at) => (at ? Date.parse(`${at}T00:00`) : 0);

/** @param {string} slug @param {string} copy */
const baseOf = (slug, copy) => `/i/${slug}/${copy}`;

/**
 * What makes a visitor's row a link (library/list.js): the address the plain HTML gives it (src/shared/public/render.ts), and a
 * folder's, which has none there, this page opened at it. A drag on it is the list's, not the browser's own of an address.
 * @param {string} name the page's @param {import("../library/tree.js").Item} item @returns {Record<string, string>}
 */
export const linkOf = (name, { id, isFolder, url }) => ({
  ...(url ? { href: url, rel: "nofollow ugc" } : { href: isFolder ? `/${name}?f=${id}` : `/i/${id}` }),
  draggable: "false",
});

/** @param {PublishedItem} item */
function fileRow(item) {
  const file = item.kind === "link" || item.kind === "updating" ? null : item;
  const ext = file ? (file.ext ?? ENDINGS[file.kind] ?? "") : "";
  const time = timeOf(item.at);
  return {
    id: item.slug,
    name: ext ? `${item.title}.${ext}` : item.title,
    folderId: item.folder,
    ext,
    kind: isFormat(ext) ? FORMATS[ext].glyph : "document",
    // Not known is no number: no folder that holds it then says a size that leaves it out (library/tree.js adds them up).
    bytes: file?.bytes ?? Number.NaN,
    status: "ready",
    // One being replaced shows as a file on its way, with nothing to open.
    derived: file ? { state: "ready", pages: file.pages } : { state: "preparing" },
    createdAt: time,
    updatedAt: time,
    thumb: file ? `${baseOf(item.slug, file.copy)}/thumb.webp` : undefined,
    disabled: false,
  };
}

/**
 * The library's answer for what was published, and the copies behind its files. No file has a time it was opened or
 * shown, which is its owner's alone.
 * @param {Published} page
 */
export function answerOf(page) {
  /** @type {Map<string, Copy>} */
  const copies = new Map();
  const files = [];
  const links = [];
  for (const item of page.items) {
    if (item.kind === "link") {
      const time = timeOf(item.at);
      links.push({
        id: item.slug,
        name: item.title,
        url: item.url,
        folderId: item.folder,
        createdAt: time,
        updatedAt: time,
      });
      continue;
    }
    if (item.kind !== "updating") copies.set(item.slug, { copy: item.copy, kind: item.kind });
    files.push(fileRow(item));
  }
  const answer = {
    // No module runs for a visitor (they are not reviewed yet), and nothing else of an account is on.
    switches: {},
    folders: page.folders.map((f) => ({ id: f.id, name: f.title, parentId: f.parent, createdAt: 0, updatedAt: 0 })),
    files,
    links,
    trash: { files: [], folders: [] },
  };
  return { answer, copies };
}

/**
 * Where the viewer reads a file's pages or its picture, and Download saves it from: a copy's own address, which never
 * changes and needs no leave (library/links.js `setLinkSource`).
 * @param {ReadonlyMap<string, Copy>} copies
 * @param {(slug: string) => Promise<FileManifest | null>} manifestOf the item's data.json
 */
export function linkSource(copies, manifestOf) {
  /** @param {string} slug @param {"bundle" | "original"} asset */
  return async (slug, asset) => {
    const held = copies.get(slug);
    if (!held) return null;
    const base = baseOf(slug, held.copy);
    const link = (/** @type {string} */ address) => ({ base: address, exp: Number.POSITIVE_INFINITY });
    if (asset === "bundle") return link(base);
    if (held.kind !== "image") return link(`${base}/file.pdf`);
    // A picture's own copy is its largest.
    const manifest = await manifestOf(slug);
    return manifest?.image.length ? link(`${base}/image-${Math.max(...manifest.image)}.jpg`) : null;
  };
}

/**
 * One file opened by its own address, as a page of one item: what its data.json says of it.
 * @param {FileManifest} file @param {number} [picture] a picture's size, which its manifest does not say
 * @returns {Published}
 */
export const alone = ({ slug, copy, title, kind, pages, pdfBytes }, picture) => ({
  ...{ name: "", title: "", about: "", initials: "", color: 0, picture: null, folders: [] },
  items: [
    { ...{ slug, copy, title, kind, folder: null, pages: pages.length }, bytes: picture ?? pdfBytes ?? undefined },
  ],
});
