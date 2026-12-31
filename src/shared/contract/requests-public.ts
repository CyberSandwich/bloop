// Contract, requests of a member's own page and of Save to Library. No prose here: the Worker takes these at run time.
import { z } from "zod";
import { ABOUT_MAX, FOLDERS_MAX, ITEMS_MAX, RANDOM_ID, TITLE_MAX } from "../public/manifest.ts";

const id = z.string().regex(RANDOM_ID);

export const nameQuery = z.strictObject({ try: z.string().max(64) });
export const nameBody = z.strictObject({ name: z.string().max(64) });
/** Without the half characters a field cut at its length can send: stored they would be longer than the page allows. */
const words = z.string().overwrite((text) => text.replace(/\p{Cs}/gu, ""));
export const pageBody = z.strictObject({
  title: words.trim().max(TITLE_MAX).optional(),
  about: words.trim().max(ABOUT_MAX).optional(),
  on: z.boolean().optional(),
  searchable: z.boolean().optional(),
  downloads: z.boolean().optional(),
});
export const pictureBody = z.strictObject({ file: z.string().min(1).max(64).nullable() });
/** `seen`: the page view's, as it was drawn when the person chose. */
const seen = z.string().min(1).max(32);
/** `violence`: the owner's No to serious violence in what is new; see the entry. */
export const confirmBody = z.strictObject({ seen, violence: z.literal(false).optional() });
export const undoBody = z.strictObject({ seen });
export const saveBody = z
  .strictObject({
    page: z.string().min(1).max(64),
    items: z.array(id).max(ITEMS_MAX).default([]),
    folders: z.array(id).max(FOLDERS_MAX).default([]),
  })
  .refine((b) => b.items.length + b.folders.length > 0);
