// Every string the file manager's writes show: their toasts, the questions before what cannot be undone, and why a name is
// refused. Loaded with the writes and the rename (library/writes.js, library/rename.js), never at first paint.

import { NO_SPACE_LINE, NO_SPACE_TITLE, TRY_LATER } from "../shared/errors.js";

/** @param {number} n @param {string} word */
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** A name inside a sentence is quoted, so a name like "this is a test" reads as one. @param {string} name */
const quote = (name) => `“${name}”`;

/** A title past this many characters would ellipsize in the toast. */
const TITLE_MAX = 30;

export const W = {
  untitled: "Untitled Folder",
  withItems: "New Folder With Items",
  /**
   * A write's toast words. One item keeps its name as the line; two or more put the count in the title and drop the line.
   * `where` (a folder, after `to` or `into`) joins the title unless the title would pass TITLE_MAX, then it is the line.
   * @param {string} verb @param {readonly string[]} names @param {string} [where] @param {"to" | "into"} [prep]
   */
  said: (verb, names, where, prep = "to") => {
    if (names.length === 1) return { title: where ? `${verb} ${prep} ${where}` : verb, body: names[0] ?? "" };
    const counted = `${names.length} Items ${verb}`;
    if (!where) return { title: counted, body: "" };
    const full = `${counted} ${prep} ${where}`;
    return full.length > TITLE_MAX ? { title: counted, body: where } : { title: full, body: "" };
  },
  /** The same for a dialog title. @param {readonly string[]} names */
  whatTitle: (names) => (names.length === 1 ? (names[0] ?? "") : plural(names.length, "Item")),
  /** A write's toast title is the event (`said` adds the count); its line is the name. */
  movedToTrash: "Moved to Trash",
  restored: "Restored",
  deleted: "Deleted",
  trashEmptied: "Trash Emptied",
  renamed: "Renamed",
  moved: "Moved",
  merged: "Merged",
  copied: "Copied",
  undone: "Undone",
  redone: "Redone",
  notALink: "Not a Link",
  linkName: "Name (Optional)",
  linkAdded: "Link Added",
  emptyTrashTitle: "Empty Trash?",
  deleteTitle: (/** @type {string} */ what) => `Delete ${what} Now?`,
  cantUndo: "This can't be undone",
  rename: "Rename",
  save: "Save",
  nameLabel: "Name",
  taken: (/** @type {string} */ name) => `${quote(name)} Is Taken`,
  /** Why a typed name is refused (shared/file-name.js nameRefusal), by its code. */
  refusal: {
    chars: `Names Can't Use < > : " / \\ | ? *`,
    control: "Names Can't Use Control Characters",
    period: "Names Can't Start With a Period",
    end: "Names Can't End With a Space or Period",
    reserved: (/** @type {string} */ name) => `${quote(name)} Is Reserved on Windows`,
    long: "Name Too Long",
  },
  /** A write the server refused: the title, then the line. */
  notSaved: "Not Saved",
  notSavedLine: TRY_LATER,
  gone: "Moved or Deleted Elsewhere",
  /** An Undo or Redo of a rename that another tab or device has renamed since: it keeps that name. */
  keptName: "Name Not Changed",
  keptNameLine: "It was renamed elsewhere",
  /** Items a write left as they were, then why where every refusal says the same. */
  unchanged: (/** @type {number} */ n) => `${n} Unchanged`,
  unchangedWhy: (/** @type {readonly (string | undefined)[]} */ codes) =>
    codes.length && codes.every((c) => c === "not_found")
      ? "Moved or deleted elsewhere"
      : codes.length && codes.every((c) => c === "bad_request")
        ? "Not allowed"
        : "",
  folderChanged: "Not Undone",
  folderChangedLine: "Something was added to the folder",
  noSpace: NO_SPACE_TITLE,
  noSpaceLine: NO_SPACE_LINE,
  tooDeep: "Folders Can't Go Any Deeper",
  /** Save to Library (library/save-from-page.js): the question, then what was refused, as a whole or in part. */
  saveAsk: (/** @type {number} */ n) => `Save ${plural(n, "Item")} to Library?`,
  saveFrom: (/** @type {string} */ page) => `From ${quote(page)}`,
  saveRefused: {
    wrong_state: { title: "This Is Your Page", body: "Its items are in your library already" },
    not_found: { title: "Page Not Found", body: "It may have been taken down" },
  },
  unsaved: (/** @type {number} */ n) => `${n} Not Saved`,
  unsavedWhy: (/** @type {readonly string[]} */ codes) => {
    const all = (/** @type {string[]} */ ...these) => codes.every((c) => these.includes(c));
    if (all("wrong_state")) return codes.length > 1 ? "They can't be downloaded" : "It can't be downloaded";
    if (all("not_found")) return "No longer on the page";
    if (all("library_full", "quota_exceeded")) return NO_SPACE_TITLE;
    return all("service_busy", "rate_limited") ? TRY_LATER : "";
  },
};
