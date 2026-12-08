// Every string the file manager's writes show: their toasts, the questions before what cannot be undone, and why a name is
// refused. Loaded with the writes and the rename (library/writes.js, library/rename.js), never at first paint.

/** @param {number} n @param {string} word */
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** A name inside a sentence is quoted, so a name like "this is a test" reads as one. @param {string} name */
const quote = (name) => `“${name}”`;

export const W = {
  untitled: "Untitled Folder",
  withItems: "New Folder With Items",
  /** What a toast names: the one item by its name, else how many. @param {readonly string[]} names */
  what: (names) => (names.length === 1 ? (names[0] ?? "") : plural(names.length, "Item")),
  /** What Copy names: the one item quoted, else how many. @param {readonly string[]} names */
  copiedWhat: (names) => (names.length === 1 ? quote(names[0] ?? "") : plural(names.length, "Item")),
  movedToTrash: (/** @type {string} */ what) => `${what} Moved to Trash`,
  restored: (/** @type {string} */ what) => `${what} Restored`,
  deleted: (/** @type {string} */ what) => `${what} Deleted`,
  trashEmptied: "Trash Emptied",
  renamedTo: (/** @type {string} */ name) => `Renamed to ${quote(name)}`,
  moved: (/** @type {string} */ what, /** @type {string} */ where) => `${what} Moved to ${where}`,
  copiedTo: (/** @type {string} */ what, /** @type {string} */ where) => `${what} Copied to ${where}`,
  mergedInto: (/** @type {string} */ what, /** @type {string} */ where) => `${what} Merged into ${where}`,
  copied: (/** @type {string} */ what) => `${what} Copied`,
  undone: "Undone",
  notALink: "That Isn't a Link",
  linkAdded: (/** @type {string} */ host) => `${host} Added`,
  noLinkCopy: "Links Can't Be Copied",
  noLinkCopyLine: "Add the address again to have another.",
  emptyTrashTitle: "Empty Trash?",
  deleteTitle: (/** @type {string} */ what) => `Delete ${what} Now?`,
  cantUndo: "This can't be undone.",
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
  notSaved: "Couldn't Save the Change",
  checkConnection: "Check your connection and try again.",
  gone: "Moved or Deleted Elsewhere",
  goneLine: "The list now shows what's there.",
  someLeft: (/** @type {number} */ n) => `${plural(n, "Item")} Couldn't Be Changed`,
  someLeftLine: "The list now shows where each one is.",
  folderChanged: "Folder Changed, Not Undone",
  folderChangedLine: "Something was added to it since.",
  noSpace: "Not Enough Space",
  noSpaceLine: "Delete files or empty the trash, then try again.",
  tooDeep: "Folders Can't Go Any Deeper",
  offline: "You're Offline",
  offlineLine: "Nothing changed. Try again once you're back online.",
};
