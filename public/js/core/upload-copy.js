// What the upload pill and its sheet say: a file's title and lines by its state, the batch's title, and the words of
// every button. Words only: no DOM, no state of its own.
import { formatBytes, progressLine } from "./upload-format.js";

const DUPLICATE = "Already in Your Library";

export const T = {
  saved: "Saved",
  addedUpNext: "Added to Up Next",
  checking: "Checking Your File",
  stillChecking: "Still Checking Your File",
  duplicate: DUPLICATE,
  waiting: "Waiting for Network",
  waitingLong: "Keep this page open. It finishes when you're back online.",
  pausedSay: "Upload Paused",
  pausedLine: "Choose the file again to finish.",
  starting: "Starting",
  canceled: "Upload Canceled",
  seeWhy: "See Why",
  /** A refusal whose words could not be loaded. @param {string} name */
  cantAdd: (name) => ({ title: `${name} Can't Be Added`, body: "Try again in a moment." }),
  /** @param {string} name */
  canceledBody: (name) => `${name} wasn't added.`,
  /** @param {string} name */
  pausedTitle: (name) => `${name} Is Paused`,
  /** @param {string} name @param {string | undefined} folder */
  twinLine: (name, folder) => (folder ? `${name} in ${folder}` : name),
  /** @param {number} n */
  uploadingMany: (n) => `Uploading ${n} Files`,
  /** @param {number} n */
  savedMany: (n) => `${n} ${n === 1 ? "File" : "Files"} Saved`,
  /** @param {number} n */
  refusedMany: (n) => `${n} Files Couldn't Be Added`,
  button: {
    close: "Close",
    cancelAll: "Cancel All",
    keepBoth: "Keep Both",
    resume: "Resume",
    pause: "Pause",
    checkAgain: "Check Again",
    retry: "Retry",
    upNext: "Add to Up Next",
    choose: "Choose File",
  },
  /** The accessible name of a file's control, by the file's name. */
  aria: {
    /** @param {string} name */
    keepBoth: (name) => `Keep Both Copies of ${name}`,
    /** @param {string} name */
    skip: (name) => `Skip ${name}`,
    /** @param {string} name */
    resume: (name) => `Resume Upload of ${name}`,
    /** @param {string} name */
    pause: (name) => `Pause Upload of ${name}`,
    /** @param {string} name */
    cancel: (name) => `Cancel Upload of ${name}`,
    /** @param {string} name */
    pill: (name) => `Uploading ${name}`,
    /** @param {string} name */
    duplicate: (name) => `${DUPLICATE}: ${name}`,
  },
};

/** @param {{state: string}} f no byte has moved yet */
export const starting = (f) => f.state === "queued" || f.state === "fingerprinting" || f.state === "starting";

/**
 * The line under a file's title, by its state: its own time left, never the batch's.
 * @param {{state: string, name: string, loaded: number, size: number, etaMs?: number}} f
 * @param {boolean} waitingLong the connection has been out a long while
 */
export function lineOf(f, waitingLong) {
  if (f.state === "uploading") return progressLine(f.loaded, f.size, f.etaMs ?? null);
  if (f.state === "user-paused") return `Paused · ${formatBytes(f.loaded, f.size)}`;
  if (f.state === "waiting") return waitingLong ? T.waitingLong : T.waiting;
  return starting(f) ? T.starting : f.name;
}

/** @param {{state: string, name: string}} f @param {boolean} added the file went onto Up Next */
export function titleOf(f, added) {
  if (f.state === "checking") return T.checking;
  if (f.state === "unsettled") return T.stillChecking;
  if (f.state === "saved") return added ? T.addedUpNext : T.saved;
  return f.name;
}

/**
 * A file's line in the sheet.
 * @param {{state: string, loaded: number, size: number}} f
 * @param {string} reason what a refusal said, once it has been told
 */
export function sheetLine(f, reason) {
  if (f.state === "saved") return T.saved;
  if (f.state === "uploading") return formatBytes(f.loaded, f.size);
  if (f.state === "user-paused") return `Paused · ${formatBytes(f.loaded, f.size)}`;
  if (f.state === "checking") return T.checking;
  if (f.state === "unsettled") return T.stillChecking;
  if (f.state === "refused") return reason;
  return f.state === "duplicate" ? T.duplicate : "Waiting";
}
