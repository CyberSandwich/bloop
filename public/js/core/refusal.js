// What a refused file says, as a toast (design.md section 7, Phone page). Lazy: a refusal is a rare path, so its words
// stay off the first load; the caller falls back to a generic toast if this fails (the failed-load toast is
// did-not-load.js).
import { NO_SPACE_LINE, NO_SPACE_TITLE, TRY_LATER } from "../shared/errors.js";

const TYPE_TITLE = "Unsupported File Type";
const TYPE_LINE = "Try a deck, document, PDF, sheet, photo or video";
const EMPTY_TITLE = "Empty File";
const LARGE_TITLE = "File Too Large";
const upTo = (/** @type {number | string} */ cap) => `Up to ${cap} MB`;
const FEW_MINUTES = "Try again in a few minutes";
/** A member has room of their own where a guest's is spent, or guests are stopped. */
const LOG_IN = "Log in to present";

/**
 * A video cap as recording time, at about 1 MB a second: an iPhone's default 1080p at 30 fps (HEVC) is about 60 MB a
 * minute (design.md, Toast). Under 2 minutes it says seconds, rounded down to 10 once there are 10; a no-break space
 * keeps the number on its unit's line.
 * @param {number} maxMB
 */
function videoTime(maxMB) {
  if (maxMB >= 120) return `${Math.floor(maxMB / 60)}\u00a0minutes`;
  const s = maxMB < 10 ? maxMB : Math.floor(maxMB / 10) * 10;
  return `${s}\u00a0second${s === 1 ? "" : "s"}`;
}

/**
 * The last five are limits a guest meets, never a member: the day's decks, the network's day, the room for all guests,
 * the guests' month, and files from guests turned off.
 * @typedef {"heic" | "type" | "empty" | "large" | "photo" | "video" | "decks" | "day" | "full" | "paused" | "off"} Problem
 */

/**
 * What the phone can name before sending. The cap is the server's (`dropMaxBytes`).
 * @param {Problem} problem
 * @param {{maxMB: number, video?: boolean}} f `video`: the file too large is a video
 * @returns {{title: string, body: string, tone: "error"}}
 */
export function refusalToast(problem, f) {
  /** @type {Record<typeof problem, [string, string]>} */
  const all = {
    heic: ["HEIC Not Converted", "Export it as JPEG"],
    type: [TYPE_TITLE, TYPE_LINE],
    empty: [EMPTY_TITLE, "Pick another file"],
    large: f.video
      ? ["Video Too Long", `Up to about ${videoTime(f.maxMB)} (${f.maxMB} MB)`]
      : [LARGE_TITLE, upTo(f.maxMB)],
    photo: ["Photo Not Sent", "This browser can't read it, try another photo"],
    video: ["Video Not Sent", "Location couldn't be removed, try another video"],
    decks: ["No More PowerPoints Today", "Send a PDF instead"],
    day: ["Too Many Files Today", "Log in or try tomorrow"],
    full: ["Bloop Is Busy", FEW_MINUTES],
    paused: ["Guest Sending Is Paused", LOG_IN],
    off: ["Files From Guests Are Off", LOG_IN],
  };
  const [title, body] = all[problem];
  return { title, body, tone: "error" };
}

/** @param {string} name "Talk.pptm" @returns {string} the extension of its macro-free twin, ".pptx" */
const plain = (name) => `.${/\.(\w{3})m$/i.exec(name)?.[1] ?? "ppt"}x`;

const ADD_AGAIN = "Add it again";
/** Refusals with a title of their own: the title, then the line. @type {Record<string, [string, string]>} */
const OWN = {
  bad_type: [TYPE_TITLE, TYPE_LINE],
  empty: [EMPTY_TITLE, "Pick another file"],
  quota_exceeded: [NO_SPACE_TITLE, NO_SPACE_LINE],
  library_full: ["Library Full", "Delete files you don't need"],
  rate_limited: ["Too Many Uploads", "Wait a minute"],
  session_full: ["No Room for More", "Remove one first"],
  service_busy: ["Bloop Is Busy", FEW_MINUTES],
  auth_required: ["Log In to Add Files", ""],
};
/** Refusals titled "Not Added": the line, or a function of the name. @type {Record<string, string | ((name: string) => string)>} */
const CANT = {
  internal: FEW_MINUTES,
  unauthorized: "Scan the code again",
  forbidden_origin: "Reload this page",
  unsupported_media_type: ADD_AGAIN,
  service_down: FEW_MINUTES,
  upload_busy: "Still finishing, try again shortly",
  upload_gone: "Ended early, add it again",
  upload_aborted: "Stopped, add it again",
  size_mismatch: "The file changed, add it again",
  length_required: "Couldn't read its size, choose it again",
  bad_request: ADD_AGAIN,
  not_found: "Upload not found, add it again",
  macro_content: (name) => `It has macros, save a copy without them as ${plain(name)}`,
  encrypted: "Remove its password, then add it again",
  bad_structure: "It's damaged, open it and save it again",
};

/**
 * The one note for the files a limit kept out; it stays. Which limit it was the server does not say, so nor does the
 * note. @param {number} n @param {number} [perDay] from the API
 */
export const limitToast = (n, perDay) => ({
  title: `${n} Not Added`,
  body: `Limit reached, try later${perDay ? ` (files: up to ${perDay} a day)` : ""}`,
  tone: /** @type {const} */ ("error"),
});

/**
 * The toast for a file the server refused, by its error code: the reason is the title and the file's name the line; the
 * detail (its limit, the fix) is in the accessible name. A code with no string reads as the plain "Not Added".
 * @param {string} name
 * @param {string} code
 * @param {number | undefined} maxMB the library's file cap, from the API
 * @returns {{title: string, body: string, named: true, label: string}}
 */
export function codeToast(name, code, maxMB) {
  /** @type {[string, string]} */
  let [title, detail] = ["Not Added", ""];
  if (code === "too_large") [title, detail] = [LARGE_TITLE, maxMB ? upTo(maxMB) : "Over the size limit"];
  else if (Object.hasOwn(OWN, code)) [title, detail] = /** @type {[string, string]} */ (OWN[code]);
  else {
    const line = (Object.hasOwn(CANT, code) && CANT[code]) || TRY_LATER;
    detail = typeof line === "function" ? line(name) : line;
  }
  const why = title === "Not Added" ? detail : [title, detail].filter(Boolean).join(". ");
  return { title, body: name, named: true, label: `${name} can't be added. ${why}` };
}
