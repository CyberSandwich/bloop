// Every string the file manager's sidebar, bars, storage meter and shortcuts list show: the regions that load after the
// list, so first paint does not carry them. The list's own words are in copy-files.js.

/** @param {number} n @param {string} word */
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const C = {
  search: "Search",
  clearSearch: "Clear Search",
  pinned: "Pinned",
  types: "Types",
  add: "Add",
  resizeSidebar: "Resize Sidebar",
  pin: "Pin to Sidebar",
  unpin: "Remove from Sidebar",
  /** What each type's rows are called in the sidebar and above their list. */
  group: {
    presentations: "Presentations",
    links: "Links",
    images: "Images",
    videos: "Videos",
    documents: "Documents",
    spreadsheets: "Spreadsheets",
    other: "Other",
  },
  /** The add actions a sidebar with room holds as rows. */
  addRow: { newFolder: "Folder", addLink: "Link", upload: "Files" },
  path: "Path",
  nMoreFolders: (/** @type {number} */ n) => plural(n, "More Folder"),
  showInFolder: "Show in Folder",
  /** A shortcut named after what it does: "Move to Trash (⌘⌫)". */
  tip: (/** @type {string} */ label, /** @type {string} */ key) => (key ? `${label} (${key})` : label),
  /** What the bars' commands are called. */
  act: {
    newFolder: "New Folder",
    addLink: "Add Link",
    upload: "Upload",
    trash: "Trash",
    moveToTrash: "Move to Trash",
    move: "Move",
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
  prefsLost: { title: "Change Not Saved", body: "Try again in a moment." },
  help: {
    title: "Keyboard Shortcuts",
    done: "Done",
    /** The rows in reading order, split into groups by the item menu's dividers; `mod` is the platform's Command or Ctrl. */
    rows: (/** @type {boolean} */ mac, /** @type {string} */ mod) => [
      [
        ["Open", mac ? "⌘O or ⌘↓" : "Enter or Ctrl+O"],
        ["Large View", "Space"],
        ["Get Info", mac ? "⌘I" : "Alt+Enter"],
      ],
      [
        ["Preview Pane", "Alt+P"],
        ["Sidebar", mac ? "⌥⌘S" : "Ctrl+B"],
      ],
      [
        ["Up and Down", "↑ ↓ (Shift Adds)"],
        ["Open or Close in Place", "→ ←"],
        ["Go Up a Folder", mac ? "⌘↑" : "Alt+↑"],
      ],
      [
        ["Search", `/ or ${mod}K`],
        ["Jump to a Name", "Type Its Name"],
      ],
      [
        ["Select All", `${mod}A`],
        ["Clear Selection", "Esc"],
      ],
      [
        ["Rename", mac ? "Return or F2" : "F2"],
        ["New Folder", mac ? "⇧N" : "Shift+N"],
      ],
      [
        ["Copy, Paste", `${mod}C, ${mod}V`],
        ["Undo", `${mod}Z`],
      ],
      [["Move to Trash", mac ? "⌘⌫" : "Delete"]],
      [["This List", `? or ${mod}/`]],
    ],
  },
};
