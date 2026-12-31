// Contract, library requests: every schema a library route parses. No prose here: the Worker takes these at run time.
import { z } from "zod";
import { isPrefs } from "../../../public/js/shared/prefs.js";
import type { Prefs } from "../../worker/library/prefs.ts";
import { ID_MAX_CHARS } from "../../worker/library/store.ts";
import { LINK_URL_MAX } from "./requests.ts";
import { CLASHES } from "./values.ts";

export const libraryId = z.string().min(1).max(ID_MAX_CHARS);
/**
 * One request is one bulk action, applied in one batch or not at all. Folders are capped at one D1 statement's binds (each
 * costs several statements and a recursive walk), files at what a batch of single-row statements keeps well under D1's
 * 1000 queries a request.
 */
const FOLDERS_MAX = 90;
const FILES_MAX = 400;
const LINKS_MAX = 60;
/** Delete Now takes links at the number the page sends (writes.js DELETE_CAPS). */
const LINKS_DELETE_MAX = 30;
/** The ids an Undo's write put inside the folders its trash takes whole (LIB-12); a Restore of more offers no Undo. */
export const WITHIN_MAX = 1000;

export const libraryPreviewBody = z.strictObject({ asset: z.enum(["bundle", "original"]) });

const items = {
  files: z.array(libraryId).max(FILES_MAX).default([]),
  folders: z.array(libraryId).max(FOLDERS_MAX).default([]),
  links: z.array(libraryId).max(LINKS_MAX).default([]),
};
export const libraryRestoreBody = z
  .strictObject({ ...items, undo: z.literal(true).optional() })
  .refine((b) => b.files.length + b.folders.length + b.links.length > 0);
export const libraryTrashBody = z
  .strictObject({ ...items, within: z.array(libraryId).max(WITHIN_MAX).optional() })
  .refine((b) => b.files.length + b.folders.length + b.links.length > 0);
/** Your Page in place of the library, at its top. With a folder given it changes nothing: the folder's own space counts. */
const space = z.literal("page").optional();
export const libraryMoveBody = z.strictObject({
  ...items,
  to: libraryId.nullable(),
  space,
  onClash: z.enum(CLASHES).default("keep_both"),
});
/** One call copies 50 items at most (library/copy.ts), so the client sends more in parts. */
export const libraryCopyBody = z
  .strictObject({ ...items, to: libraryId.nullable(), space })
  .refine((b) => b.files.length + b.folders.length + b.links.length > 0);
export const libraryDeleteBody = z.union([
  z
    .strictObject({
      ids: z.array(libraryId).max(FILES_MAX).default([]),
      folders: z.array(libraryId).max(FOLDERS_MAX).default([]),
      links: z.array(libraryId).max(LINKS_DELETE_MAX).default([]),
    })
    .refine((b) => b.ids.length + b.folders.length + b.links.length > 0),
  z.strictObject({ all: z.literal(true) }),
]);
export const libraryFolderBody = z.strictObject({
  name: z.string().max(400),
  parentId: libraryId.nullable().default(null),
  space,
});
export const libraryNameBody = z.strictObject({ name: z.string().max(400) });
export const libraryPrefsBody = z.custom<Prefs>(isPrefs);
export const libraryLinkBody = z.strictObject({
  url: z.string().min(1).max(LINK_URL_MAX),
  /** Instead of the site's title. */
  name: z.string().max(400).optional(),
  folderId: libraryId.nullable().default(null),
  space,
});
