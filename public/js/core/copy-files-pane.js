// Every string the file manager's preview pane, information sheet and large view show: the regions that load on intent,
// so first paint does not carry them. The list's own words are in copy-files.js, the menus' in copy-files-menus.js.

/** @param {number} n @param {string} word */
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const V = {
  information: "Information",
  resizePane: "Resize Preview",
  largeView: "Large View",
  close: "Close",
  present: "Present",
  stopPresenting: "Stop Presenting",
  done: "Done",
  download: "Download",
  retry: "Retry",
  getHelp: "Get Help",
  newFolderWith: "New Folder with Selection",
  copy: "Copy",
  copied: "Copied",
  copyFailed: "Couldn't Copy",
  /** A picture's description where it has no name of its own. */
  page: (/** @type {number} */ n) => `Page ${n}`,
  slideOf: (/** @type {number} */ i, /** @type {number} */ n) => `Slide ${i} of ${n}`,
  prevSlide: "Previous Slide",
  nextSlide: "Next Slide",
  uploadingPct: (/** @type {number} */ p) => `Uploading ${p}%`,
  selected: (/** @type {string} */ what) => `${what} Selected`,
  inTotal: (/** @type {string} */ size) => `${size} in total`,
  nItems: (/** @type {number} */ n) => plural(n, "Item"),
  failedOurs: "Something went wrong on our side. Retry, or contact support if it happens again.",
  stillDownloads:
    "Only presenting it on the web is affected. The file itself is fine: download it here, or on any screen you present to.",
  textFailed: "Couldn't Show This File. It Still Downloads.",
  /** The information rows' names. */
  row: { items: "Items", contents: "Contents", where: "Where", pages: "Pages" },
};
