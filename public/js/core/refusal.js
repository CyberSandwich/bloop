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
        body: "Reload to try again.",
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
    heic: ["This HEIC Photo Can't Be Converted", "This browser can't read it. Export it as JPEG and try again."],
    type: [TYPE_TITLE, `Choose a ${FILE_KINDS} file.`],
    empty: [EMPTY_TITLE, "Choose another file."],
    large: f.video
      ? ["Video Too Long", `${takes} videos up to about ${videoTime(f.maxMB)} (${f.maxMB} MB). Trim it and try again.`]
      : [LARGE_TITLE, `${takes} files up to ${f.maxMB} MB.`],
    photo: ["This Photo Can't Be Sent", "This browser can't read it. Try another photo."],
    video: ["This Video Can't Be Sent", "bloop couldn't remove its location. Try another video."],
  };
  const [title, body] = all[problem];
  return { title, body, tone: "error" };
}

/** @param {string} name "Talk.pptm" @returns {string} the extension of its macro-free twin, ".pptx" */
const plain = (name) => `.${/\.(\w{3})m$/i.exec(name)?.[1] ?? "ppt"}x`;

const FEW_MINUTES = "Try again in a few minutes.";
/** Refusals with a title of their own: the title, then the line. @type {Record<string, [string, string]>} */
const OWN = {
  bad_type: [TYPE_TITLE, "bloop takes decks, documents, PDFs, spreadsheets, text, photos and videos."],
  empty: [EMPTY_TITLE, ""],
  quota_exceeded: ["Not Enough Space", "Delete files or empty the trash to add this one."],
  library_full: ["Your Library Is Full", "Delete files you no longer need, then add this one."],
  rate_limited: ["Too Many Uploads Right Now", "Wait a minute, then try again."],
  service_busy: ["bloop Is Busy Right Now", FEW_MINUTES],
  auth_required: ["Sign In to Add Files", "Your sign-in ended. Sign in again, then add the file."],
};
/** Refusals titled "{name} Can't Be Added": the line, or a function of the name. @type {Record<string, string | ((name: string) => string)>} */
const CANT = {
  internal: `bloop hit a problem adding this file. ${FEW_MINUTES}`,
  unauthorized: "This phone's pairing ended. Pair it with the screen again, then add the file.",
  forbidden_origin: "This page can't add files. Reload it, then try again.",
  unsupported_media_type: "bloop couldn't read this file as sent. Add it again.",
  service_down: `Something's wrong on bloop's side. ${FEW_MINUTES}`,
  upload_busy: "bloop is still finishing this upload. Wait a moment, then try again.",
  upload_gone: "This upload ended before it finished. Add the file again.",
  upload_aborted: "The upload was stopped. Add the file again.",
  size_mismatch: "This file changed while it was being added. Add it again.",
  length_required: "bloop couldn't read this file's size. Choose it again.",
  bad_request: "bloop couldn't take this file as sent. Add it again.",
  not_found: "bloop can't find this upload. Add the file again.",
  macro_content: (name) => `This file has macros. Save a copy without them as ${plain(name)}.`,
  encrypted: "This file is password protected. Remove the password, then add it again.",
  bad_structure: "This file is damaged. Open it on your computer and save it again.",
};

/**
 * The toast for a file the server refused, by its error code. A code with no string reads as the plain "Can't Be Added".
 * @param {string} name
 * @param {string} code
 * @param {number | undefined} maxMB the library's file cap, from the API
 * @returns {{title: string, body: string}}
 */
export function codeToast(name, code, maxMB) {
  if (code === "too_large")
    return {
      title: LARGE_TITLE,
      body: maxMB ? `bloop takes files up to ${maxMB} MB.` : "This file is over bloop's size limit.",
    };
  if (Object.hasOwn(OWN, code)) {
    const [title, body] = /** @type {[string, string]} */ (OWN[code]);
    return { title, body };
  }
  const line = (Object.hasOwn(CANT, code) && CANT[code]) || "Try again in a moment.";
  return { title: `${name} Can't Be Added`, body: typeof line === "function" ? line(name) : line };
}
