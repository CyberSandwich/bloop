// Contract, the lists the Worker builds from. Apart from the schemas and without zod: the Worker takes these at run
// time, and what shares a module with them ships with them. A schema file the Worker takes a value from ships whole.
import { OPEN_MODES } from "../protocol/core.ts";

/** What an item is shown as. */
export const ITEM_KINDS = ["deck", "pdf", "doc", "sheet", "text", "image", "video"] as const;

/** What a screen may ask a link for: an open mode, or a viewer item's bundle. */
export const LINK_PURPOSES = [...OPEN_MODES, "bundle"] as const;

/** What to do with a name the folder already holds. */
export const CLASHES = ["keep_both", "replace", "merge"] as const;

/** The most part URLs one request asks for. */
export const URL_BATCH = 8;
