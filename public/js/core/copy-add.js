// What an added file's row says when it stops (design.md, Phone: Add a File): one short reason per refusal.
// Lazy with core/add.js: a refusal is a rare path, so its words stay off /a's first load.
import { MAX_ITEMS } from "../shared/session.js";

/** The server's refusals of a staged file, by error code. @type {Record<string, string>} */
const WHY = {
  too_large: "Over the size limit",
  bad_type: "Type not supported",
  empty: "File is empty",
  macro_content: "Has macros",
  encrypted: "Password protected",
  bad_structure: "File is damaged",
  session_full: "No room for more files",
  upload_gone: "Upload ended early",
  limit_reached: "Limit reached, try later",
  rate_limited: "Too many at once, try again",
  storage_full: "Bloop is busy, try again later",
  drop_disabled: "Files from phones are off here",
  file_type_refused: "Send a PDF instead",
};

/** @param {string} code */
export const reasonOf = (code) => WHY[code] ?? "Couldn't be added";

/** A pick over a session cap is shown disabled with one of these, never dropped (D9). */
export const itemsFull = `${MAX_ITEMS} files at most`;
/** @param {number} maxMB */
export const bytesOver = (maxMB) => `Over ${maxMB} MB in all`;
