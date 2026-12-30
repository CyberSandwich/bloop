// The phone's dead ends: what each says, its face (core/message.js) and its one way on. Lazy (phone/ends.js), asked for
// beside the claim, so the first load carries the words of the working states alone (copy-phone.js). A line says only what
// the page knows: a failure in a session may have left the files up, and nothing seen is never "nothing was shared".
/** @import {PhoneStateKey} from "../../../src/shared/protocol.ts" */
/** @import {PhoneAction, PhoneCopy, PhoneFacts} from "../types.js" */

import { BLOCKED, IF_IT_LASTS, OFFLINE_LINE, OFFLINE_TITLE, SESSION_ENDED, TRY_LATER } from "../shared/errors.js";
import { BLANK, END, TRY_AGAIN } from "./copy-phone.js";

/** The waitlist form, as content/site.json names it; each link adds its ?source=. */
export const WAITLIST_FORM = "https://tally.so/r/Yj4KAN";
export const MAIL_SUBJECT = "Bloop isn't responding";

const ENTER_CODE = { id: "code", label: "Enter Code", kind: /** @type {const} */ ("primary"), href: "/code" };
const DONE = { id: "done", label: "Done", kind: /** @type {const} */ ("primary") };
/** A demo's end leads to the waitlist, in the same tab; Back is the way out. */
const WAITLIST = {
  id: "waitlist",
  label: "Join the Waitlist",
  kind: /** @type {const} */ ("primary"),
  href: `${WAITLIST_FORM}?source=phone`,
  waitlist: true,
};
const resultActions = (/** @type {PhoneFacts} */ f) => /** @type {PhoneAction[]} */ ([f.demo ? WAITLIST : DONE]);
/**
 * In an approved session a failure keeps End, the phone's only way to end it. Offline too: the words can outlast the
 * drop, with the files up and the phone back on.
 */
const retryActions = (/** @type {PhoneFacts} */ f) =>
  /** @type {PhoneAction[]} */ (f.live ? [END, TRY_AGAIN] : [TRY_AGAIN]);

const MAYBE_UP = "Your files may still be on the screen";
/** End did not go through. @param {PhoneStateKey} key @returns {PhoneCopy} */
const endFailed = (key) => ({
  ...BLANK,
  title: "Session Didn't End",
  body: `${MAYBE_UP}, ${key === "offline" ? "check your connection" : "try again"}`,
  actions: [END],
  face: ["triangle-alert", "error"],
});

/** What the room PC still holds, from what this session handed it; nothing for a file only the screen's page showed. */
const leftLine = (/** @type {PhoneFacts["left"]} */ left) =>
  left?.ppt && left.download
    ? "Close the file on the room PC and delete any download there"
    : left?.ppt
      ? "Close the file on the room PC"
      : left?.download
        ? "Delete the download on the room PC"
        : "";

/** An end leaves something to do on the room PC, or nothing. @param {PhoneFacts} f @returns {Pick<PhoneCopy, "body" | "face">} */
function endedWords(f) {
  if (f.demo) return { body: "That was the demo", face: ["circle-check", "success"] };
  const job = leftLine(f.left);
  if (job) return { body: `${job}, Bloop has stopped sharing your files`, face: ["monitor", "warning"] };
  return {
    // A session this phone never saw approved may have shared nothing.
    body: f.left?.shared ? "Bloop has stopped sharing your files" : "Bloop isn't sharing your files",
    face: ["circle-check", "success"],
  };
}

/**
 * Any key copy-phone.js has no words for.
 * @param {PhoneStateKey} key
 * @param {PhoneFacts} f
 * @returns {PhoneCopy}
 */
export function endCopy(key, f) {
  // The end may be in before the failure's own answer: a result is never a failed End.
  if (f.revoking && key !== "ended" && key !== "canceled") return endFailed(key);
  switch (key) {
    case "match_wrong":
      return {
        ...BLANK,
        title: "That Wasn't the Screen's Number",
        body: "Nothing was shared, scan again or type the code",
        actions: [ENTER_CODE],
        face: ["circle-x", "error"],
      };
    case "needs_admin":
      return {
        ...BLANK,
        title: "Your IT Must Approve Bloop",
        body: "Ask your IT team to approve it, then scan again",
        actions: [DONE],
        face: ["building-2", "warning"],
      };
    case "guest_pass_needed":
      return {
        ...BLANK,
        title: "Get a Guest Link First",
        body: "Open the link on this phone, then scan the code again",
        actions: [DONE],
        face: ["ticket", "warning"],
      };
    case "guest_off":
      return {
        ...BLANK,
        title: "This Room Can't Take Files",
        body: "Ask your IT team to turn on files from phones",
        actions: [DONE],
        face: ["monitor-x", "warning"],
      };
    case "ended":
      return { ...BLANK, title: SESSION_ENDED, actions: resultActions(f), ...endedWords(f) };
    case "canceled":
      return {
        ...BLANK,
        title: "Approval Canceled",
        body: "Nothing was shared",
        actions: resultActions(f),
        face: ["circle-x", "plain"],
      };
    case "expired":
      return f.nocode
        ? {
            ...BLANK,
            title: "Scan the Code",
            body: "Point your phone camera at the code on the screen",
            actions: [ENTER_CODE],
            face: ["scan-line", "plain"],
          }
        : {
            ...BLANK,
            title: "This Code Has Expired",
            body: "Scan the new code on the screen",
            actions: [ENTER_CODE],
            face: ["clock", "warning"],
          };
    case "taken":
      return {
        ...BLANK,
        title: "This Code Was Already Used",
        body: "Scan the new code on the screen",
        actions: [ENTER_CODE],
        face: ["scan-line", "warning"],
      };
    case "offline":
      return {
        ...BLANK,
        title: OFFLINE_TITLE,
        body: f.live ? `${MAYBE_UP}, check your connection` : OFFLINE_LINE,
        actions: retryActions(f),
        face: ["wifi-off", "warning"],
      };
    case "rate_limited":
      return {
        ...BLANK,
        title: "Too Many Scans Right Now",
        body: "Wait a minute, then scan again",
        actions: [DONE],
        face: ["hourglass", "warning"],
      };
    case "busy":
      return {
        ...BLANK,
        title: "Bloop Is Busy",
        body: "Try again in a few minutes",
        actions: [DONE],
        face: ["hourglass", "warning"],
      };
    case "network_blocked":
      return {
        ...BLANK,
        title: BLOCKED,
        body: f.live ? `${MAYBE_UP}, switch to mobile data` : "Switch to mobile data, then try again",
        actions: retryActions(f),
        face: ["shield-x", "error"],
      };
    case "service_down":
      return {
        ...BLANK,
        title: "Bloop Isn't Responding",
        body: `${f.live ? MAYBE_UP : TRY_LATER}, ${IF_IT_LASTS}`,
        actions: retryActions(f),
        face: ["cloud-off", "error"],
      };
    case "framed":
      return { ...BLANK, title: "Open This Page Directly", face: ["triangle-alert", "plain"] };
    default:
      // The file is named only where one is up or was picked.
      return f.live || f.picked
        ? {
            ...BLANK,
            title: "Couldn't Open Your File",
            body: f.live ? `${MAYBE_UP}, try again` : "Check it opens on your phone, then try again",
            actions: retryActions(f),
            face: ["file-x", "error"],
          }
        : {
            ...BLANK,
            title: "Something Went Wrong",
            body: TRY_LATER,
            actions: retryActions(f),
            face: ["triangle-alert", "error"],
          };
  }
}
