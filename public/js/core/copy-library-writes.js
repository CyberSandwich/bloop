// Every string the file manager's writes show: their toasts, the questions before what cannot be undone, and why a name is
// refused. Loaded with the writes and the rename (library/writes.js, library/rename.js), never at first paint.

/** @param {number} n @param {string} word */
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** A name inside a sentence is quoted, so a name like "this is a test" reads as one. @param {string} name */
const quote = (name) => `“${name}”`;

export const W = {
  untitled: "Untitled Folder",
  withItems: "New Folder With Items",
  /** A toast's line for a write: the one item by its name, else how many. @param {readonly string[]} names */
  what: (names) => (names.length === 1 ? (names[0] ?? "") : plural(names.length, "item")),
  /** The same for a dialog title. @param {readonly string[]} names */
  whatTitle: (names) => (names.length === 1 ? (names[0] ?? "") : plural(names.length, "Item")),
  /** A write's toast title is the event; its line is `what`. */
  movedToTrash: "Moved to Trash",
  restored: "Restored",
  deleted: "Deleted",
  trashEmptied: "Trash Emptied",
  renamed: "Renamed",
  moved: (/** @type {string} */ where) => `Moved to ${where}`,
  copiedTo: (/** @type {string} */ where) => `Copied to ${where}`,
  mergedInto: (/** @type {string} */ where) => `Merged into ${where}`,
  copied: "Copied",
  undone: "Undone",
  redone: "Redone",
  notALink: "That Isn't a Link",
  linkAdded: "Link Added",
  noLinkCopy: "Couldn't Copy Link",
  noLinkCopyLine: "Add the address again to have another",
  emptyTrashTitle: "Empty Trash?",
  deleteTitle: (/** @type {string} */ what) => `Delete ${what} Now?`,
  cantUndo: "This can't be undone",
  rename: "Rename",
  save: "Save",
  nameLabel: "Name",
  taken: (/** @type {string} */ name) => `${quote(name)} Is Already Taken`,
  /** Why a typed name is refused (shared/file-name.js nameRefusal), by its code. */
  refusal: {
    chars: `Names Can't Use < > : " / \\ | ? *`,
    control: "Names Can't Use Control Characters",
    period: "Names Can't Start With a Period",
    end: "Names Can't End With a Space or Period",
    reserved: (/** @type {string} */ name) => `${quote(name)} Is Reserved on Windows`,
    long: "That Name Is Too Long",
  },
  /** A write the server refused: the title, then the line. */
  notSaved: "Not Saved",
  checkConnection: "Check your connection and try again",
  gone: "Moved or Deleted Elsewhere",
  goneLine: "The list now shows what's there",
  someLeft: "Some Not Changed",
  someLeftLine: (/** @type {number} */ n) => `${plural(n, "item")} unchanged, the list shows where`,
  folderChanged: "Not Undone",
  folderChangedLine: "Something was added to the folder since",
  noSpace: "Not Enough Space",
  noSpaceLine: "Delete files or empty the trash, then try again",
  tooDeep: "Folders Can't Go Any Deeper",
  offline: "You're Offline",
  offlineLine: "Nothing changed, try again once you're back online",
};
