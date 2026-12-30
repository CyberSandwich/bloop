// Contract, requests of the upload routes (/api/uploads, /api/stage). No prose: the Worker takes these at run time, so
// this file ships whole.
import { z } from "zod";
import { sha } from "../../worker/shapes.ts";
import { CLASHES, URL_BATCH } from "./values.ts";

/** A phone's file for the room (/api/stage). */
export const stageCreateBody = z.strictObject({
  name: z.string().min(1),
  bytes: z.number().int().min(1),
  /** SHA-256 in lower-case hex: the file's key, by which a create is resumed. */
  fingerprint: sha,
});
/** The library's create also takes the folder, and Keep Both. */
export const libraryCreateBody = stageCreateBody.extend({
  folderId: z.string().min(1).max(64).optional(),
  allowDuplicate: z.boolean().optional(),
});
export const partUrlsBody = z.strictObject({
  parts: z.array(z.number().int().min(1)).min(1).max(URL_BATCH),
});
export const completeBody = z.strictObject({ onClash: z.enum(CLASHES).optional() });
