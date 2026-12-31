// What an added file's row says when it stops (design.md, Phone: Add a File): one short reason per refusal.
// Lazy with core/add.js: a refusal is a rare path, so its words stay off /a's first load.
import { MAX_ITEMS } from "../shared/session.js";

/** The server's refusals of a staged file, by error code. @type {Record<string, string>} */
const WHY = {
  too_large: "Too large, send a smaller file",
  bad_type: "Not supported, send a PDF",
  empty: "Empty file, pick another",
  macro_content: "Has macros, send a PDF",
  encrypted: "Remove its password, add again",
  bad_structure: "Damaged, save it again",
  session_full: "Full, remove a file first",
  upload_gone: "Upload ended early, add it again",
  limit_reached: "Limit reached, try later",
  rate_limited: "Too many at once, try again",
  storage_full: "Bloop is busy, try again later",
  drop_disabled: "Files from phones off, log in",
  file_type_refused: "Send a PDF instead",
  mp4_only: "Send an MP4 instead",
  decks_spent: "Send a PDF instead",
  guests_paused: "Guest sending paused, log in",
};

/** @param {string} code */
export const reasonOf = (code) => WHY[code] ?? "Couldn't be added, add it again";

/** The title over `itemsFull` where a whole step is refused. */
export const noRoom = "No Room for More";
export const itemsFull = `${MAX_ITEMS} files at most`;
