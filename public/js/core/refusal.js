// What a refused file says, as a toast (design.md section 7, Phone page), and the one toast for a lazy part that did
// not load. Lazy: a refusal is a rare path, so its words stay off the first load; the caller falls back to a generic
// toast if this fails.
import { OFFLINE_LINE } from "../shared/errors.js";
import { FORMATS } from "../shared/formats.js";

const GLYPH_WORD = { deck: "presentation", document: "document", sheet: "spreadsheet", image: "photo", video: "video" };

/** "presentation, document, spreadsheet, photo or video": each kind of format the table holds, once. */
const FILE_KINDS = [...new Set(Object.values(FORMATS).map((f) => GLYPH_WORD[f.glyph]))]
  .join(", ")
  .replace(/, (?=[^,]*$)/, " or ");

/**
 * The toast for a lazy `import()` that failed (design rule 6's fallback): "Length Didn't Load". Online, the cause is a
 * deploy that replaced the build this page came from, so it offers Reload; offline it says to check the connection.
 * @param {string} thing Title Case, no period
 * @returns {{title: string, body: string, tone: "error", action?: {label: string, run: () => void}}}
 */
export const didntLoad = (thing) =>
  globalThis.navigator?.onLine === false
    ? { title: `${thing} Didn't Load`, body: OFFLINE_LINE, tone: "error" }
    : {
        title: `${thing} Didn't Load`,
        body: "Reload to try again",
        tone: "error",
        action: { label: "Reload", run: () => globalThis.location.reload() },
      };

const TYPE_TITLE = "This File Type Isn't Supported";
const EMPTY_TITLE = "This File Is Empty";
const LARGE_TITLE = "File Too Large";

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

/** @typedef {"heic" | "type" | "empty" | "large" | "photo" | "video"} Problem */

/**
 * What the phone can name before sending. The cap is the server's (`dropMaxBytes`).
 * @param {Problem} problem
 * @param {{demo: boolean, maxMB: number, video?: boolean}} f `video`: the file too large is a video
 * @returns {{title: string, body: string, tone: "error"}}
 */
export function refusalToast(problem, f) {
  const takes = f.demo ? "The demo takes" : "bloop takes";
  /** @type {Record<typeof problem, [string, string]>} */
  const all = {
    heic: ["This HEIC Photo Can't Be Converted", "Export it as JPEG and try again"],
    type: [TYPE_TITLE, `Choose a ${FILE_KINDS} file`],
    empty: [EMPTY_TITLE, "Choose another file"],
    large: f.video
      ? ["Video Too Long", `${takes} videos up to about ${videoTime(f.maxMB)} (${f.maxMB} MB)`]
      : [LARGE_TITLE, `${takes} files up to ${f.maxMB} MB`],
    photo: ["This Photo Can't Be Sent", "This browser can't read it, try another photo"],
    video: ["This Video Can't Be Sent", "Location couldn't be removed, try another video"],
  };
  const [title, body] = all[problem];
  return { title, body, tone: "error" };
}

/** @param {string} name "Talk.pptm" @returns {string} the extension of its macro-free twin, ".pptx" */
const plain = (name) => `.${/\.(\w{3})m$/i.exec(name)?.[1] ?? "ppt"}x`;

const FEW_MINUTES = "Try again in a few minutes";
const BLOOP_PROBLEM = "Something went wrong, try again in a few minutes";
/** Refusals with a title of their own: the title, then the line. @type {Record<string, [string, string]>} */
const OWN = {
  bad_type: [TYPE_TITLE, "Try a deck, document, PDF, sheet, photo or video"],
  empty: [EMPTY_TITLE, ""],
  quota_exceeded: ["Not Enough Space", "Delete files or empty the trash to add this one"],
  library_full: ["Your Library Is Full", "Delete files you don't need, then add this one"],
  rate_limited: ["Too Many Uploads Right Now", "Wait a minute, then try again"],
  service_busy: ["bloop Is Busy Right Now", FEW_MINUTES],
  auth_required: ["Sign In to Add Files", "Sign in again, then add the file"],
};
/** Refusals titled "Not Added": the line, or a function of the name (the toast's label names the file). @type {Record<string, string | ((name: string) => string)>} */
const CANT = {
  internal: BLOOP_PROBLEM,
  unauthorized: "Pair this phone again, then add the file",
  forbidden_origin: "Reload this page and try again",
  unsupported_media_type: "Couldn't read it as sent, add it again",
  service_down: BLOOP_PROBLEM,
  upload_busy: "Still finishing this upload, try again shortly",
  upload_gone: "This upload ended early, add the file again",
  upload_aborted: "The upload was stopped, add the file again",
  size_mismatch: "The file changed while adding, add it again",
  length_required: "Couldn't read its size, choose it again",
  bad_request: "Couldn't take it as sent, add it again",
  not_found: "Can't find this upload, add the file again",
  macro_content: (name) => `It has macros, save a copy without them as ${plain(name)}`,
  encrypted: "Remove its password, then add it again",
  bad_structure: "It's damaged, open it and save it again",
};

/**
 * The toast for a file the server refused, by its error code. A code with no string reads as the plain "Not Added".
 * @param {string} name
 * @param {string} code
 * @param {number | undefined} maxMB the library's file cap, from the API
 * @returns {{title: string, body: string, label?: string}}
 */
export function codeToast(name, code, maxMB) {
  if (code === "too_large")
    return {
      title: LARGE_TITLE,
      body: maxMB ? `bloop takes files up to ${maxMB} MB` : "This file is over bloop's size limit",
    };
  if (Object.hasOwn(OWN, code)) {
    const [title, body] = /** @type {[string, string]} */ (OWN[code]);
    return { title, body };
  }
  const line = (Object.hasOwn(CANT, code) && CANT[code]) || "Try again in a moment";
  const body = typeof line === "function" ? line(name) : line;
  return { title: "Not Added", body, label: `${name} can't be added. ${body}` };
}
