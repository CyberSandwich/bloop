// Contract, library requests: every schema a library route parses. No prose here: the Worker takes these at run time.
import { z } from "zod";
import { isPrefs } from "../../../public/js/shared/prefs.js";
import type { Prefs } from "../../worker/library/prefs.ts";
import { ID_MAX_CHARS } from "../../worker/library/store.ts";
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
export const libraryItemsBody = z
  .strictObject(items)
  .refine((b) => b.files.length + b.folders.length + b.links.length > 0);
export const libraryTrashBody = z
  .strictObject({ ...items, within: z.array(libraryId).max(WITHIN_MAX).optional() })
  .refine((b) => b.files.length + b.folders.length + b.links.length > 0);
export const libraryMoveBody = z.strictObject({
  ...items,
  to: libraryId.nullable(),
  onClash: z.enum(CLASHES).default("keep_both"),
});
/** A link is not copied on its own (a second one is an Add Link); a folder's links come with it. */
export const libraryCopyBody = z
  .strictObject({ files: items.files, folders: items.folders, to: libraryId.nullable() })
  .refine((b) => b.files.length + b.folders.length > 0);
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
});
export const libraryNameBody = z.strictObject({ name: z.string().max(400) });
export const libraryPrefsBody = z.custom<Prefs>(isPrefs);
/** The stored address stays within what a URL bar and a D1 row keep comfortably. */
export const LINK_URL_MAX = 2048;
export const libraryLinkBody = z.strictObject({
  url: z.string().min(1).max(LINK_URL_MAX),
  folderId: libraryId.nullable().default(null),
});
