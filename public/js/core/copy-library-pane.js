// Every string the file manager's preview pane, information sheet and large view show: the regions that load on intent,
// so first paint does not carry them. The list's own words are in copy-library.js, the menus' in copy-library-menus.js.
import { HELD, TRY_LATER } from "../shared/errors.js";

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
  retry: "Try Again",
  getHelp: "Get Help",
  newFolderWith: "New Folder with Selection",
  copy: "Copy",
  copyValue: (/** @type {string} */ value) => `Copy ${value}`,
  copied: "Copied",
  copyFailed: "Couldn't Copy",
  /** A picture's description where it has no name of its own. */
  page: (/** @type {number} */ n) => `Page ${n}`,
  slideOf: (/** @type {number} */ i, /** @type {number} */ n) => `Slide ${i} of ${n}`,
  prevSlide: "Previous Slide",
  nextSlide: "Next Slide",
  selected: (/** @type {string} */ what) => `${what} Selected`,
  /** A chooser's pane with nothing to preview (an empty list). */
  noneSelected: "No Files Selected",
  inTotal: (/** @type {string} */ size) => `${size} in total`,
  nItems: (/** @type {number} */ n) => plural(n, "Item"),
  failedOurs: "Something went wrong at Bloop, retry or contact support if it happens again",
  /**
   * A failure the user can fix names the fix, and a type bloop never shows says so, by the converter's or the validator's
   * code; a converter that failed to start says so, and any other (cut short or not stored included) is ours; Retry fits both.
   */
  failWhy: /** @type {Record<string, string>} */ ({
    password: "Protected by a password: remove it, then add it again",
    encrypted: "Protected by a password: remove it, then add it again",
    macros: "It has macros that can't run: save a copy without them, then add it again",
    damaged: "The file looks damaged: open and save it again, then add it",
    corrupt: "The file looks damaged: open and save it again, then add it",
    unsupported: "Can't present this type of file on the web",
    start_failed: "Couldn't prepare it to present here, retry or download it",
  }),
  /** A conversion held to the next UTC day heals itself, so it has no Retry; busy has no line. */
  heldWhy: /** @type {Record<string, string>} */ ({
    daily_limit: HELD,
    daily_budget: HELD,
  }),
  retryingPct: (/** @type {number} */ p) => `Retrying ${p}%`,
  retried: (/** @type {number} */ n) => `Retried ${n === 1 ? "once" : `${n} times`}, with the same result`,
  retryFailed: "Still Can't Present",
  retryRefused: "Couldn't Retry",
  retryLater: TRY_LATER,
  /** The support mail of a failed file: what the user saw and tried, then what support needs to find it; never the file. */
  supportSubject: (/** @type {string} */ name, /** @type {string} */ code) =>
    `Can't Present on the Web: ${name} (${code})`,
  supportBody: (
    /** @type {{saw: string, tries: number, name: string, kind: string, size: string, where: string, uploaded: string, now: string, code: string, ref: string}} */ f,
  ) =>
    [
      "Hi Bloop support,",
      "",
      `My file didn't convert. Bloop said: "${f.saw}"`,
      f.tries ? `I retried ${plural(f.tries, "time")} and it failed again.` : "I haven't retried yet.",
      "",
      "Details:",
      `File: ${f.name}`,
      `Type: ${f.kind}, ${f.size}`,
      `Folder: ${f.where}`,
      `Uploaded: ${f.uploaded}`,
      `Reported: ${f.now}`,
      `Error: ${f.code}`,
      `Reference: ${f.ref}`,
      "",
      "Only these details are sent; the file itself isn't attached.",
      "",
      "Anything else Bloop should know:",
      "",
      "",
    ].join("\n"),
  /** A paused upload's button: it opens the file picker, and the same file carries on where the upload stopped. */
  resume: "Resume",
  /** A paused upload's kind, so its row's second line says what it waits for. */
  paused: "Upload Interrupted",
  uploaded: "Uploaded",
  /** Two or more files put the count in the title, as a write's toast does. */
  uploadedMany: (/** @type {number} */ n) => `${n} Uploaded`,
  couldntUpload: "Couldn't Upload",
  failedPrepare: (/** @type {number} */ n) => `Couldn't Prepare ${plural(n, "File")}`,
  failedUpload: (/** @type {number} */ n) => `Couldn't Upload ${plural(n, "File")}`,
  already: "Already in Library",
  keepBoth: "Keep Both",
  saveReady: "Ready to Save",
  save: "Save",
  textFailed: "Couldn't show this file, try Download or another network",
  /** The information rows' names. */
  row: {
    items: "Items",
    contents: "Contents",
    where: "Where",
    pages: "Pages",
    dims: "Dimensions",
    taken: "Date Taken",
    camera: "Camera",
    lens: "Lens",
    exposure: "Exposure",
    software: "Edited With",
    colorSpace: "Color Space",
    profile: "Color Profile",
    duration: "Duration",
    codec: "Video Codec",
    fps: "Frame Rate",
    audio: "Audio",
    aperture: (/** @type {number} */ n) => `f/${n}`,
    shutter: (/** @type {string} */ s) => `${s} s`,
    iso: (/** @type {number} */ n) => `ISO ${n}`,
    rate: (/** @type {number} */ n) => `${n} fps`,
    size: (/** @type {number} */ w, /** @type {number} */ h) => `${w} x ${h}`,
    mp: (/** @type {number} */ n) => `${n} MP`,
    at: (/** @type {string} */ date, /** @type {string} */ clock) => `${date} at ${clock}`,
  },
};
