// What a refused file says, as a toast (design.md section 7, Phone page), and the one toast for a lazy part that did
// not load. Lazy: a refusal is a rare path, so its words stay off the first load; the caller falls back to a generic
// toast if this fails.
import { NO_SPACE_LINE, NO_SPACE_TITLE, OFFLINE_LINE, TRY_LATER } from "../shared/errors.js";

/**
 * The toast for a lazy `import()` that failed (design rule 6's fallback): "Length Didn't Load". Online, the cause is a
 * deploy that replaced the build this page came from, so its Reload button is the whole fix; offline it says to check
 * the connection.
 * @param {string} thing Title Case, no period
 * @returns {{title: string, body: string, tone: "error", action?: {label: string, run: () => void}}}
 */
export const didntLoad = (thing) =>
  globalThis.navigator?.onLine === false
    ? { title: `${thing} Didn't Load`, body: OFFLINE_LINE, tone: "error" }
    : {
        title: `${thing} Didn't Load`,
        body: "",
        tone: "error",
        action: { label: "Reload", run: () => globalThis.location.reload() },
      };

const TYPE_TITLE = "Unsupported File Type";
const TYPE_LINE = "Try a deck, document, PDF, sheet, photo or video";
const EMPTY_TITLE = "Empty File";
const LARGE_TITLE = "File Too Large";
const upTo = (/** @type {number | string} */ cap) => `Up to ${cap} MB`;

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
 * @param {{maxMB: number, video?: boolean}} f `video`: the file too large is a video
 * @returns {{title: string, body: string, tone: "error", reason: string}} `reason`: the file's row says it in one line,
 *   a size refusal with its limit
 */
export function refusalToast(problem, f) {
  /** @type {Record<typeof problem, [string, string]>} */
  const all = {
    heic: ["HEIC Not Converted", "Export it as JPEG"],
    type: [TYPE_TITLE, TYPE_LINE],
    empty: [EMPTY_TITLE, ""],
    large: f.video
      ? ["Video Too Long", `Up to about ${videoTime(f.maxMB)} (${f.maxMB} MB)`]
      : [LARGE_TITLE, upTo(f.maxMB)],
    photo: ["Photo Not Sent", "This browser can't read it, try another photo"],
    video: ["Video Not Sent", "Location couldn't be removed, try another video"],
  };
  const [title, body] = all[problem];
  const reason = problem === "large" ? `${title}, ${body.charAt(0).toLowerCase()}${body.slice(1)}` : title;
  return { title, body, tone: "error", reason };
}

/** @param {string} name "Talk.pptm" @returns {string} the extension of its macro-free twin, ".pptx" */
const plain = (name) => `.${/\.(\w{3})m$/i.exec(name)?.[1] ?? "ppt"}x`;

const FEW_MINUTES = "Try again in a few minutes";
const ADD_AGAIN = "Add it again";
/** Refusals with a title of their own: the title, then the line. @type {Record<string, [string, string]>} */
const OWN = {
  bad_type: [TYPE_TITLE, TYPE_LINE],
  empty: [EMPTY_TITLE, ""],
  quota_exceeded: [NO_SPACE_TITLE, NO_SPACE_LINE],
  library_full: ["Library Full", "Delete files you don't need"],
  rate_limited: ["Too Many Uploads", "Wait a minute"],
  service_busy: ["bloop Is Busy", FEW_MINUTES],
  auth_required: ["Sign In to Add Files", ""],
};
/** Refusals titled "Not Added": the line, or a function of the name. @type {Record<string, string | ((name: string) => string)>} */
const CANT = {
  internal: FEW_MINUTES,
  unauthorized: "Pair this phone again",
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
