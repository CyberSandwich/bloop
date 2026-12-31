// Every string the file manager's sidebar, bars, storage meter and shortcuts list show: the regions that load after the
// list, so first paint does not carry them. The list's own words are in copy-library.js.
import { NO_SPACE_LINE, NO_SPACE_TITLE, TRY_LATER } from "../shared/errors.js";
import { F } from "./copy-library.js";

/** @param {number} n @param {string} word */
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const C = {
  search: F.search,
  clearSearch: F.clearSearch,
  pinned: "Pinned",
  types: "Types",
  add: "Add",
  resizeSidebar: "Resize Sidebar",
  pin: "Pin to Sidebar",
  unpin: "Remove from Sidebar",
  /** The list to approve from, on a phone or a computer, comes with these ticked; Approve is still the member's. */
  preselect: "Preselect for Approval",
  unpreselect: "Stop Preselecting",
  /** What each type's rows are called in the sidebar and above their list. */
  group: {
    presentations: "Slides",
    modules: "Modules",
    links: "Links",
    images: "Pictures",
    videos: "Videos",
    documents: "Documents",
    spreadsheets: "Spreadsheets",
    other: "Other",
  },
  /** Slide files counted in a folder: "2 Slides" would count slides. */
  decks: "Decks",
  /** The add actions a sidebar with room holds as rows. */
  addRow: { newFolder: "Folder", newModule: "Module", addLink: "Link", upload: "Files" },
  path: "Path",
  nMoreFolders: (/** @type {number} */ n) => plural(n, "More Folder"),
  showInFolder: "Show in Folder",
  /** What the move bar says is moving: files, or items once a folder is among them. */
  moving: (/** @type {number} */ n, /** @type {boolean} */ folders) => plural(n, folders ? "Item" : "File"),
  /** A shortcut named after what it does: "Move to Trash (⌘⌫)". */
  tip: (/** @type {string} */ label, /** @type {string} */ key) => (key ? `${label} (${key})` : label),
  /** What the bars' commands are called. */
  act: {
    newFolder: "New Folder",
    addLink: "Add Link",
    upload: "Add Files",
    trash: "Trash",
    moveToTrash: "Move to Trash",
    move: "Move",
    select: "Select",
    selectAll: "Select All",
    deselectAll: "Deselect All",
    done: "Done",
    cancel: "Cancel",
    moveHere: "Move Here",
    emptyTrash: "Empty Trash",
    deleteNow: "Delete Now",
    restore: "Restore",
    more: "More",
  },
  storage: {
    label: "Storage",
    used: "Storage Used",
    progress: "Upload Progress",
    usedOf: (/** @type {string} */ used, /** @type {string} */ limit) => `${used} of ${limit} used`,
    usedPct: (/** @type {number} */ p) => `${p}% Used`,
    trashUses: (/** @type {string} */ size, /** @type {string} */ limit) => `Trash uses ${size} of ${limit}`,
    trashShort: (/** @type {string} */ size) => `Trash ${size}`,
    uploading: (/** @type {number} */ n) => `Uploading ${plural(n, "File")}`,
    uploadingPct: (/** @type {number} */ p) => `Uploading ${p}%`,
  },
  /** What the keyboard's commands are called. */
  keys: {
    next: "Next Row",
    prev: "Previous Row",
    extendNext: "Add Next Row",
    extendPrev: "Add Previous Row",
    stepIn: "Open in Place",
    stepOut: "Close in Place",
    up: "Go Up a Folder",
    jump: "Jump to a Name",
  },
  /** A drop that pinned items has no name to give, so the title is the count. */
  nPinned: (/** @type {number} */ n) => `${n} Pinned`,
  /** Why nothing can be added now. */
  up: {
    paused: "Uploads Paused",
    pausedBody: "Presenting and downloads still work",
    full: NO_SPACE_TITLE,
    fullBody: NO_SPACE_LINE,
  },
  prefsLost: { title: "Not Saved", body: TRY_LATER },
  help: { title: "Keyboard Shortcuts" },
};
