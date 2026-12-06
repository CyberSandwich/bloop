// The library page's rules, without the DOM: what a row shows, who may be ticked, and how Up Next changes.
// The server decides; these only shape the optimistic step and the words.
import { choiceTail, DISABLED_REASON, dateText, fontsNote, preparingText, reasonOf, T } from "../core/copy-library.js";
import { splitName } from "../core/format.js";
import { FORMATS, isFormat, presentable } from "../shared/formats.js";
import { sizeLabel } from "../shared/units.js";

/** @import {Glyph} from "../shared/formats.js" */

/**
 * @typedef {{id: string, name: string, ext: string, bytes: number, status: string, refusal?: string, updatedAt: number,
 *   lastPresentedAt?: number, selected: boolean, trashedAt?: number, purgeAfter?: number, disabled: boolean,
 *   derived: {state: string, done?: number, total?: number, pages?: number, fontsMissing?: string[]}, thumb?: string,
 *   upload?: string, paused?: boolean, folder?: string, kind?: Glyph}} Row
 * `upload` is set on a row the page made from an open upload: its upload id. `kind` is the server's; a row made here
 * has none, and the extension stands in.
 * @typedef {{uploadId: string, fileId: string, name: string, bytes: number, createdAt: number}} OpenUpload
 * @typedef {"on" | "readonly" | "off"} Switch
 * @typedef {{id: string, name: string, items: number, purgeAfter?: number}} Folder
 * @typedef {{view: string, sort: string, files: Row[], next: string | null, uploads: OpenUpload[], upNext: string[],
 *   folder?: {id: string, name: string} | null, path?: {id: string, name: string}[], folders?: Folder[], others?: Row[],
 *   quota: {used: number, reserved: number, limit: number}, trash: {count: number, bytes: number},
 *   limits: {upNext: number, folderDepth: number, trashDays: number, maxFileBytes: number, largeFileChoiceBytes?: number},
 *   switches: {uploads: Switch, previews: Switch, export: Switch}, account: {state: string, admin?: boolean}}} List
 */

/** A stored extension as the table's key, any case; null for one the table does not name. @param {string} ext */
export const extOf = (ext) => {
  const key = ext.toLowerCase();
  return isFormat(key) ? key : null;
};

/** @param {string} ext */
const formatOf = (ext) => {
  const key = extOf(ext);
  return key ? FORMATS[key] : null;
};

/** The file's conversion has finished (a video's 720p counts: the server lists it ready). @param {Row} row */
export const converted = (row) => row.derived.state === "ready";

/** The row's glyph: the server's kind, else the extension's. @param {Row} row @returns {Glyph} */
export const glyphOf = (row) => row.kind ?? formatOf(row.ext)?.glyph ?? "document";

/** "PowerPoint", "PDF": the kind line 2 names. @param {string} ext */
export const kindWord = (ext) => formatOf(ext)?.label ?? "File";

/** A deck, document or PDF is shown as slides or pages, so its tile is contained. @param {string} ext */
export const pagedTile = (ext) => ["deck", "doc", "pdf"].includes(formatOf(ext)?.kind ?? "");

/**
 * The size the Present sheet names when the screen will ask how to open the first file (a deck over the server's
 * largeFileChoiceBytes, design-surfaces.md "Library"), else null; null too while the list does not carry the number.
 * @param {Row} row @param {List} list
 */
function choiceSize(row, list) {
  const over = list.limits.largeFileChoiceBytes;
  return over !== undefined && glyphOf(row) === "deck" && row.bytes > over ? sizeLabel(row.bytes) : null;
}

/**
 * A name as the head that may take the ellipsis and the tail that never does: splitName's, or for a name too short
 * for it to split, the extension, so a narrow row still says the file's kind (design-surfaces.md "Library").
 * @param {string} name @returns {[string, string]}
 */
export function nameParts(name) {
  const [head, tail] = splitName(name);
  const dot = name.lastIndexOf(".");
  return tail || dot < 1 ? [head, tail] : [name.slice(0, dot), name.slice(dot)];
}

/** A row still on its way: an open upload, or a settled file the server is still checking. @param {Row} row */
export const pending = (row) => row.upload !== undefined || row.status === "checking";

/** A settled file, not still on its way. @param {Row} row */
const settled = (row) => !pending(row) && row.status === "ready";

/**
 * Whether a screen can show the file now (formats.js `presentable`): false while its rendition is still to come, null
 * for a type the table does not name. @param {Row} row
 */
const presentNow = (row) => {
  const ext = extOf(row.ext);
  return ext && presentable(ext, converted(row));
};

/**
 * The tick exists only on a ready, enabled file the converter did not refuse whose present route is ready; a type the
 * table does not name never ticks (design-surfaces.md "Library"). @param {Row} row
 */
export const canTick = (row) =>
  settled(row) && !row.disabled && row.derived.state !== "failed" && presentNow(row) === true;

/** Refused files never reach the list (design-surfaces.md "Library upload"); a stale answer may still name one. @param {Row} row */
const listed = (row) => row.status !== "refused";

/**
 * The rows All Files shows: open uploads first (the newest on top), then the files in the server's order. An upload
 * whose file row already exists is that row.
 * @param {List} list
 * @returns {Row[]}
 */
export function allRows(list) {
  const have = new Set(list.files.map((f) => f.id));
  const uploads = [...list.uploads]
    .filter((u) => !have.has(u.fileId))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((u) => ({
      id: u.fileId,
      name: u.name,
      ext: u.name.includes(".") ? (u.name.split(".").pop() ?? "") : "",
      bytes: u.bytes,
      status: "checking",
      updatedAt: u.createdAt,
      selected: false,
      disabled: false,
      derived: { state: "none" },
      upload: u.uploadId,
    }));
  return [...uploads, ...list.files.filter(listed)];
}

/** Up Next's rows in Up Next order; an id the page has no row for is left out. @param {List} list */
export function upNextRows(list) {
  // A file of the open folder is in that folder; the server names the folder only of the rows from elsewhere.
  const here = list.folder ? list.files.map((f) => ({ ...f, folder: list.folder?.name })) : list.files;
  const byId = new Map([...(list.others ?? []), ...here].map((f) => [f.id, f]));
  return list.upNext.flatMap((id) => {
    const row = byId.get(id);
    return row && !row.trashedAt ? [row] : [];
  });
}

/**
 * What the Present sheet says opens first: Up Next's first file, and the line after its name when the screen will ask
 * how to open it; null with Up Next empty. @param {List} list @returns {{name: string, tail: string} | null}
 */
export function opensFirst(list) {
  const first = upNextRows(list)[0];
  if (!first) return null;
  const size = choiceSize(first, list);
  return { name: first.name, tail: size ? choiceTail(size) : "" };
}

/**
 * A tick's result: the order it leaves, or `full` when it would be one past the limit (the tick stays off).
 * @param {string[]} order @param {string} id @param {boolean} on @param {number} max
 * @returns {{order: string[], full: boolean}}
 */
export function tick(order, id, on, max) {
  if (!on) return { order: order.filter((x) => x !== id), full: false };
  if (order.includes(id)) return { order, full: false };
  if (order.length >= max) return { order, full: true };
  return { order: [...order, id], full: false };
}

/** The order with `id` moved by `delta` places, held inside the ends. @param {string[]} order @param {string} id @param {number} delta */
export function move(order, id, delta) {
  const from = order.indexOf(id);
  if (from < 0) return order;
  const to = Math.min(order.length - 1, Math.max(0, from + delta));
  if (to === from) return order;
  const out = order.filter((x) => x !== id);
  out.splice(to, 0, id);
  return out;
}

/**
 * The order with `id` back at index `at` (clamped to the end), keeping whatever changed since it left; an `at` below 0
 * (it was not in Up Next) or an id already there leaves the order as it is.
 * @param {string[]} order @param {string} id @param {number} at
 */
export const reinsert = (order, id, at) =>
  at < 0 || order.includes(id) ? order : [...order.slice(0, at), id, ...order.slice(at)];

/** The list with every copy of `row` replaced, the selection mirrored into Up Next. @param {List} list @param {Row} row */
export function withRow(list, row) {
  const files = list.files.map((f) => (f.id === row.id ? { ...f, ...row } : f));
  const others = list.others?.map((f) => (f.id === row.id ? { ...f, ...row } : f));
  const inOrder = list.upNext.includes(row.id);
  const upNext =
    row.selected && !inOrder
      ? [...list.upNext, row.id]
      : !row.selected && inOrder
        ? list.upNext.filter((x) => x !== row.id)
        : list.upNext;
  return { ...list, files, ...(others ? { others } : {}), upNext };
}

/** The list without the files and folders named (moved to the trash or to another folder). @param {List} list @param {string[]} ids */
export const withoutRows = (list, ids) => ({
  ...list,
  files: list.files.filter((f) => !ids.includes(f.id)),
  ...(list.others ? { others: list.others.filter((f) => !ids.includes(f.id)) } : {}),
  ...(list.folders ? { folders: list.folders.filter((f) => !ids.includes(f.id)) } : {}),
  upNext: list.upNext.filter((x) => !ids.includes(x)),
});

/** The list with Up Next set to `order`, each file's tick following it. @param {List} list @param {string[]} order */
export const withOrder = (list, order) => {
  const ticked = (/** @type {Row} */ f) => (f.selected === order.includes(f.id) ? f : { ...f, selected: !f.selected });
  return {
    ...list,
    upNext: order,
    files: list.files.map(ticked),
    ...(list.others ? { others: list.others.map(ticked) } : {}),
  };
};

/**
 * The list with a later page's files after its own (a file already there is not listed twice) and that page's cursor.
 * @param {List} list @param {List} page @returns {List}
 */
export function appendPage(list, page) {
  const have = new Set(list.files.map((f) => f.id));
  return { ...list, files: [...list.files, ...page.files.filter((f) => !have.has(f.id))], next: page.next };
}

/** A row of this list wherever it sits: the folder's own files, or Up Next's from other folders. @param {List} list @param {string} id */
export const findRow = (list, id) =>
  list.files.find((f) => f.id === id) ?? list.others?.find((f) => f.id === id) ?? null;

/**
 * What line 2 says after the kind and size: a chip ("Preparing Slides" amber, "Can't Show Slides" or "Unavailable"
 * rose) with its reason, or the fonts note, or nothing.
 * @param {Row} row
 * @returns {{tone: "amber" | "rose" | null, chip: string, reason: string, fonts: string}}
 */
export function status(row) {
  const none = { tone: null, chip: "", reason: "", fonts: "" };
  if (row.disabled) return { ...none, tone: "rose", chip: T.unavailable, reason: DISABLED_REASON };
  if (row.paused) return { ...none, tone: "amber", chip: T.pausedRow };
  if (row.derived.state === "failed") return { ...none, tone: "rose", chip: T.cantShow, reason: reasonOf(row.refusal) };
  if (row.derived.state === "preparing")
    return { ...none, tone: "amber", chip: preparingText(row.derived.done, row.derived.total) };
  if (settled(row) && presentNow(row) === false) return { ...none, tone: "amber", chip: T.preparing };
  const missing = row.derived.fontsMissing?.length ?? 0;
  return missing ? { ...none, fonts: fontsNote(missing) } : none;
}

/**
 * Line 2's words before any chip: "PowerPoint · 18 MB · Edited today". A refused or disabled file says its reason
 * instead of the date, so the line stays one sentence.
 * @param {Row} row @param {number} now @param {string} [timeZone]
 */
export function rowLine(row, now, timeZone) {
  const s = status(row);
  if (s.reason) return "";
  const parts = [kindWord(row.ext), sizeLabel(row.bytes)];
  if (!pending(row)) parts.push(dateText(row, now, timeZone));
  return parts.join(" · ");
}

/**
 * The answer a page paints from: a stored copy that does not parse as a list, or is another folder's, is no copy.
 * @param {string | null} text @param {string | null} folder the folder the page is opening @returns {List | null}
 */
export function cached(text, folder) {
  if (!text) return null;
  try {
    const list = JSON.parse(text);
    const same = (list?.folder?.id ?? null) === folder;
    return same && Array.isArray(list?.files) && Array.isArray(list?.upNext) && list?.quota ? list : null;
  } catch {
    return null;
  }
}
