// The phone's files as the Library's list reads them: the input of library/tree.js `build`, so the chooser draws them
// with no case of its own. Pure: no DOM, no clock but the `now` the caller passes.
/** @import {Entry, ListFolder} from "../../../src/shared/protocol.ts" */
/** @import {WireRow} from "../../../src/worker/library/response.ts" */
/** @import {WireLink} from "../shared/links.js" */
/**
 * What this module reads of an add (types.d.ts AddRec), named here so it type-checks without the DOM types that file
 * brings: a node test imports it.
 * @typedef {{key: string, fileId: string | null, name: string, size: number, type: string, thumb: string | null,
 *   state: string, fraction: number | null, reason: string, folderId?: string}} AddRec
 */
import { thumbOf } from "../core/demo.js";
import { HELD, UNPREPARED } from "../shared/errors.js";
import { FORMATS, isFormat, isNative } from "../shared/formats.js";
import { typeOfName } from "../shared/names.js";
import { shareOf } from "./share.js";

/** The states of an add still on its way. */
const SENDING = new Set(["preparing", "uploading", "waiting", "checking"]);
/**
 * The states of an add that will not arrive by itself: the tree lists them failed, with their words on the row (a status
 * "refused" row is dropped by `build`). `paused` is staged on the server with no bytes here until the file is chosen again.
 */
const OFF = new Set(["failed", "paused"]);
/** The ring holds below full until the server answers (design.md, Loader). */
const RING_MAX = 0.99;

/** An add's id in the list: the server's staged id once it has one, else the key this page made. @param {AddRec} a */
export const idOf = (a) => a.fileId ?? a.key;

/**
 * @param {{id: string, name: string, type: string, bytes: number, at: number, folderId?: string | null | undefined,
 *   thumb?: string | null, state: string, code?: string, fonts?: string[] | undefined}} f
 * @returns {WireRow}
 */
function row({ id, name, type, bytes, at, folderId, thumb, state, code, fonts }) {
  /** @type {WireRow} */
  const out = {
    id,
    name,
    ext: type,
    kind: isFormat(type) ? FORMATS[type].glyph : "document",
    bytes,
    // "checking" is what tree.js lists as uploading: the row shows its ring.
    status: state === "uploading" ? "checking" : "ready",
    createdAt: at,
    updatedAt: at,
    disabled: false,
    derived: { state: state === "uploading" ? "ready" : state },
    space: null,
  };
  if (folderId) out.folderId = folderId;
  if (code) out.derived.code = code;
  if (fonts) out.derived.fontsMissing = fonts;
  if (thumb) out.thumb = thumb;
  return out;
}

/**
 * The list with what the member preselected at its top: a file marked by itself stands there like any other, out of its
 * folder; a marked folder stands there with all it holds, wherever it was. A folder left with nothing by that is not shown.
 * @param {Entry[]} entries @param {ListFolder[]} folders @param {readonly string[]} marks
 * @returns {{entries: Entry[], folders: ListFolder[]}}
 */
export function lifted(entries, folders, marks) {
  if (!marks.length) return { entries, folders };
  const up = new Set(marks);
  const files = entries.map((e) => (up.has(e.id) && e.folderId ? { ...e, folderId: null } : e));
  /** The folders that hold something. @param {Entry[]} es @param {ListFolder[]} fs */
  const holders = (es, fs) => new Set([...es.map((e) => e.folderId), ...fs.map((f) => f.parentId)]);
  const held = holders(entries, folders);
  let kept = folders.map((f) => (up.has(f.id) ? { ...f, parentId: null } : f));
  for (let before = -1; before !== kept.length; ) {
    before = kept.length;
    const now = holders(files, kept);
    kept = kept.filter((f) => now.has(f.id) || !held.has(f.id));
  }
  return { entries: files, folders: kept };
}

/**
 * What `build` takes for the phone: the list's own entries and folders, then the files this phone added.
 * @param {{entries: Entry[], folders?: ListFolder[] | undefined, adds: AddRec[], view: {mode: "demo" | "live", kind: string | null}}} from
 * @param {number} now
 */
export function feedOf({ entries, folders = [], adds, view }, now) {
  /** @type {WireRow[]} */
  const files = [];
  /** @type {WireLink[]} */
  const links = [];
  for (const e of entries) {
    if (e.kind === "link") {
      const icon = thumbOf(e, view);
      links.push({
        id: e.id,
        name: e.title,
        url: e.url,
        createdAt: 0,
        updatedAt: 0,
        folderId: e.folderId ?? undefined,
        ...(icon ? { icon } : {}),
      });
    } else {
      // Held to another day, a PowerPoint deck still opens on the PC, so it can be picked; anything else cannot be shown
      // at all, so it stands with what failed, under its reason.
      const off = !!e.held && !(isFormat(e.type) && isNative(e.type));
      files.push(
        row({
          id: e.id,
          name: e.name,
          type: e.type,
          bytes: e.size ?? 0,
          at: e.modifiedAt,
          folderId: e.folderId,
          thumb: thumbOf(e, view),
          state: off ? "failed" : e.preparing || e.held ? "preparing" : "ready",
          // The Library's code for it: the pane words it (copy-library-pane.js heldWhy).
          ...(e.held ? { code: e.held === "failed" ? UNPREPARED : off ? HELD : "daily_limit" } : {}),
          fonts: e.fontsMissing,
        }),
      );
    }
  }
  for (const a of adds) {
    const state = SENDING.has(a.state) ? "uploading" : OFF.has(a.state) ? "failed" : "ready";
    files.push(
      row({
        id: idOf(a),
        name: a.name,
        // The record's type is a stand-in for a file of no known type (core/add.js): the name says what it is.
        type: typeOfName(a.name) ?? "",
        bytes: a.size,
        at: now,
        folderId: a.folderId,
        thumb: a.thumb,
        state,
        ...(state === "failed" ? { code: a.reason } : {}),
      }),
    );
  }
  return {
    folders: folders.map((f) => ({ ...f, createdAt: 0, updatedAt: 0 })),
    files,
    links,
    trash: { files: [], links: [], folders: [] },
  };
}

/** The store's `sent` map for the adds on their way: id to the fraction the ring shows. @param {AddRec[]} adds @returns {Record<string, number>} */
export const sentOf = (adds) =>
  Object.fromEntries(
    adds.filter((a) => SENDING.has(a.state)).map((a) => [idOf(a), Math.min(a.fraction ?? 0, RING_MAX)]),
  );

/** The store's `batch` for the adds on their way. @param {AddRec[]} adds */
export const batchOf = (adds) => shareOf(adds.filter((a) => SENDING.has(a.state)));
