// The phone's files as the Library's list reads them: the input of library/tree.js `build`, so the chooser draws them
// with no case of its own. Pure: no DOM, no clock but the `now` the caller passes.
/** @import {Entry, ListFolder} from "../../../src/shared/protocol.ts" */
/** @import {WireRow} from "../../../src/worker/library/response.ts" */
/** @import {WireLink} from "../shared/links.js" */
/**
 * What this module reads of an add (types.d.ts AddRec), named here so it type-checks without the DOM types that file
 * brings: a node test imports it.
 * @typedef {{key: string, fileId: string | null, name: string, size: number, type: string, thumb: string | null,
 *   state: string, fraction: number | null, reason: string}} AddRec
 */
import { thumbOf } from "../core/demo.js";
import { FORMATS, isFormat } from "../shared/formats.js";
import { typeOfName } from "../shared/names.js";

/** The states of an add still on its way. `paused` is staged on the server with no bytes here: it waits like the rest. */
const SENDING = new Set(["preparing", "uploading", "waiting", "checking", "paused"]);
/** The states of an add that will not arrive: the tree lists them failed (a status "refused" row is dropped by `build`). */
const OFF = new Set(["failed", "refused"]);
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
  };
  if (folderId) out.folderId = folderId;
  if (code) out.derived.code = code;
  if (fonts) out.derived.fontsMissing = fonts;
  if (thumb) out.thumb = thumb;
  return out;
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
      files.push(
        row({
          id: e.id,
          name: e.name,
          type: e.type,
          bytes: e.size ?? 0,
          at: e.modifiedAt,
          folderId: e.folderId,
          thumb: thumbOf(e, view),
          state: e.preparing || e.held ? "preparing" : "ready",
          // The Library's code for it: the pane words it (copy-library-pane.js heldWhy).
          ...(e.held ? { code: "daily_limit" } : {}),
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
