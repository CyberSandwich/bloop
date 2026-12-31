// The phone's dead ends: what each says, its face (core/message.js) and its one way on. Lazy (phone/ends.js), asked for
// beside the claim, so the first load carries the words of the working states alone (copy-phone.js). A line says only what
// the page knows: a failure in a session may have left the files up, and nothing seen is never "nothing was shared".
/** @import {PhoneStateKey} from "../../../src/shared/protocol.ts" */
/** @import {PhoneAction, PhoneCopy, PhoneFacts} from "../types.js" */

import { BLOCKED, OFFLINE_TITLE, SESSION_ENDED, SUPPORT } from "../shared/errors.js";
import { LASTS } from "../shared/support.js";
import { BLANK, END, TRY_AGAIN } from "./copy-phone.js";

const ENTER_CODE = { id: "code", label: "Enter Code", kind: /** @type {const} */ ("primary"), href: "/code" };
const SCAN = { id: "scan", label: "Scan Code", kind: /** @type {const} */ ("primary") };
const STOP_SCAN = { id: "scan-stop", label: "Cancel", kind: /** @type {const} */ ("secondary") };
/** A guest whose files are refused still has the library's. */
const LOG_IN = { id: "signin", label: "Log In", kind: /** @type {const} */ ("primary"), href: "/signin?next=/a" };
/** A demo's end leads to /signin, in the same tab: its Sign Up is the real one or the waitlist, as the server says. */
const START = { id: "start", label: "Get Started", kind: /** @type {const} */ ("primary"), href: "/signin" };
/** Nothing is left to press on any other result: its line says so, as a join's does (copy-join-ends.js). */
const resultActions = (/** @type {PhoneFacts} */ f) => (f.demo ? [START] : []);
/**
 * In an approved session a failure keeps End, the phone's only way to end it. Offline too: the words can outlast the
 * drop, with the files up and the phone back on.
 */
const retryActions = (/** @type {PhoneFacts} */ f) =>
  /** @type {PhoneAction[]} */ (f.live ? [END, TRY_AGAIN] : [TRY_AGAIN]);

const SCAN_TITLE = "Scan the Code";
const AIM = "Point your camera at the screen";
const MAYBE_UP = "Files may still be on the screen";
/** End did not go through. @param {PhoneStateKey} key @returns {PhoneCopy} */
const endFailed = (key) => ({
  ...BLANK,
  title: "Session Didn't End",
  body: key === "offline" ? "Offline, files may still be up" : MAYBE_UP,
  actions: [END],
  face: ["triangle-alert", "error"],
});

/** What is left to do on the room PC with what this session handed it; nothing for a file only the screen's page showed. */
function leftLine(/** @type {PhoneFacts["left"]} */ left) {
  // Deleting it means closing it first.
  return left?.download ? "Delete the file on the room PC" : left?.ppt ? "Close the file on the room PC" : "";
}

/** An end leaves something to do on the room PC, or nothing. @param {PhoneFacts} f @returns {Pick<PhoneCopy, "body" | "face">} */
function endedWords(f) {
  if (f.demo) return { body: "That was the demo", face: ["circle-check", "success"] };
  const job = leftLine(f.left);
  // The title says that Bloop has stopped; the line is for what only a person can do.
  if (job) return { body: job, face: ["monitor", "warning"] };
  return { body: "You can close this page", face: ["circle-check", "success"] };
}

/**
 * A card that asks for the screen's code: a phone with a camera scans it here, else it is typed.
 * @param {PhoneFacts} f @param {PhoneCopy} card @returns {PhoneCopy}
 */
function asksCode(f, card) {
  switch (f.camera) {
    case "there":
      return { ...card, actions: [{ ...ENTER_CODE, kind: "secondary" }, SCAN] };
    case "on":
      return { ...card, title: SCAN_TITLE, body: AIM, actions: [STOP_SCAN], face: ["scan-line", "plain"] };
    case "refused":
    case "failed":
      return {
        ...card,
        title: f.camera === "refused" ? "Camera Not Allowed" : "Camera Didn't Start",
        body: "Enter the code instead",
        face: ["scan-line", "warning"],
      };
    default:
      return card;
  }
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
        title: "Not the Screen's Number",
        body: "Not shared, use the new code",
        actions: [ENTER_CODE],
        face: ["circle-x", "error"],
      };
    case "needs_admin":
      return {
        ...BLANK,
        title: "IT Must Approve Bloop",
        body: "Ask your IT, then scan again",
        actions: [ENTER_CODE],
        face: ["building-2", "warning"],
      };
    case "guest_pass_needed":
      return {
        ...BLANK,
        title: "Get a Guest Link First",
        body: "Open it here, then scan again",
        actions: [ENTER_CODE],
        face: ["ticket", "warning"],
      };
    case "guest_off":
      return {
        ...BLANK,
        title: "Files From Guests Are Off",
        body: "Log in to present",
        actions: [LOG_IN],
        face: ["monitor-x", "warning"],
      };
    case "guests_paused":
      return {
        ...BLANK,
        title: "Guest Sending Is Paused",
        body: "Log in to present",
        actions: [LOG_IN],
        face: ["monitor-x", "warning"],
      };
    case "ended":
      return { ...BLANK, title: SESSION_ENDED, actions: resultActions(f), ...endedWords(f) };
    case "canceled":
      return {
        ...BLANK,
        title: "Approval Canceled",
        body: f.demo ? "Nothing shared" : "Nothing shared, close this page",
        actions: resultActions(f),
        face: ["circle-x", "plain"],
      };
    case "expired":
      return asksCode(
        f,
        f.nocode
          ? {
              ...BLANK,
              title: SCAN_TITLE,
              body: f.camera ? "It's on the big screen" : AIM,
              actions: [ENTER_CODE],
              face: ["scan-line", "plain"],
            }
          : {
              ...BLANK,
              title: "Code Expired",
              body: "Scan or type the new one",
              actions: [ENTER_CODE],
              face: ["clock", "warning"],
            },
      );
    case "taken":
      return asksCode(f, {
        ...BLANK,
        title: "Code Already Used",
        body: "Scan or type the new one",
        actions: [ENTER_CODE],
        face: ["scan-line", "warning"],
      });
    case "offline":
      return {
        ...BLANK,
        title: OFFLINE_TITLE,
        body: f.live ? MAYBE_UP : "Check your connection",
        actions: retryActions(f),
        face: ["wifi-off", "warning"],
      };
    case "rate_limited":
      return {
        ...BLANK,
        title: "Too Many Scans",
        // The count is a minute's, for a scanned code and a typed one.
        body: "Wait a minute, then try again",
        actions: [ENTER_CODE],
        face: ["hourglass", "warning"],
      };
    case "busy":
      return {
        ...BLANK,
        title: "Bloop Is Busy",
        body: "Try again in a few minutes",
        actions: retryActions(f),
        face: ["hourglass", "warning"],
      };
    case "network_blocked":
      return {
        ...BLANK,
        title: BLOCKED,
        body: f.live ? "Use mobile data, files may be up" : "Switch to mobile data",
        actions: retryActions(f),
        face: ["shield-x", "error"],
      };
    case "service_down":
      return {
        ...BLANK,
        title: "Bloop Isn't Responding",
        body: f.live ? `Files up? Email ${SUPPORT}` : LASTS,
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
            body: f.live ? MAYBE_UP : "Make sure the file opens",
            actions: retryActions(f),
            face: ["file-x", "error"],
          }
        : {
            ...BLANK,
            title: "Something Went Wrong",
            body: LASTS,
            actions: retryActions(f),
            face: ["triangle-alert", "error"],
          };
  }
}
