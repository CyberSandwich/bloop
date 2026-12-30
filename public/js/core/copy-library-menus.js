// Every string the file manager's menus and dialogs show: the regions that load after the list, so first paint does not
// carry them. The list's own words are in copy-library.js, the sidebar's and bars' in copy-library-chrome.js.

/** @param {number} n @param {string} word */
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** A name inside a sentence is quoted, so a name like "this is a test" reads as one. @param {string} name */
const quote = (name) => `“${name}”`;

export const M = {
  /** What the commands only a menu or a key reaches are called. */
  cmd: {
    rename: "Rename",
    info: "Get Info",
    share: "Share…",
    copy: "Copy",
    paste: "Paste",
    undo: "Undo",
    redo: "Redo",
    large: "Large View",
    download: "Download",
    retry: "Try Again",
    support: "Get Help",
    folderWith: (/** @type {number} */ n) => `New Folder with Selection (${plural(n, "Item")})`,
    openLink: "Open Link",
    openTab: "Open in New Tab",
  },
  /** A link's Information rows besides Kind, and its video's Play. */
  link: {
    title: "Title",
    address: "Address",
    added: "Added",
    play: "Play",
    openNamed: (/** @type {string} */ name) => `Open ${name}`,
  },
  sortBy: "Sort By",
  columns: "Columns",
  moveLeft: "Move Left",
  moveRight: "Move Right",
  folders: "Folders",
  folder: "Folder",
  uploadFiles: "Add Files",
  uploadFolder: "Add Folder",
  /** The Add Files button's own menu: the button already says Add. */
  pickFiles: "Files…",
  pickFolder: "Folder…",
  nItems: (/** @type {number} */ n) => plural(n, "Item"),
  /** The shortcuts list's names that no one command is called. */
  help: {
    upDown: "Up and Down",
    clearSelection: "Clear Selection",
    copyPaste: "Copy, Paste",
    thisList: "This List",
    jumpKeys: "Type Its Name",
  },
  applyToAll: (/** @type {number} */ n) => `Apply to All (${n})`,
  clash: {
    title: (/** @type {string} */ name) => `${quote(name)} Already Exists`,
    folder: "folder",
    file: "file",
    mergeBtn: "Merge",
    replaceBtn: "Replace",
    keepBtn: "Keep Both",
    merge: (/** @type {string} */ where) => `Merge adds the items it lacks; Replace overwrites the folder in ${where}`,
    replace: (/** @type {string} */ what, /** @type {string} */ where) =>
      `Replacing it overwrites the ${what} in ${where}`,
  },
};
