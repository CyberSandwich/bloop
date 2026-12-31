// The phone's strings, the working states' alone: a dead end's are copy-ends.js, lazy.
/** @import {PhoneStateKey} from "../../../src/shared/protocol.ts" */
/** @import {PhoneAction, PhoneCopy, PhoneFacts} from "../types.js" */

import { SESSION_ENDED } from "../shared/errors.js";
import { pageCount } from "./page-count.js";

/** Revokes the stored OneDrive access (/api/me/disconnect). */
const DISCONNECT = { id: "disconnect", label: "Disconnect OneDrive", kind: /** @type {const} */ ("text") };

/**
 * The preview's count pill and its accessible name for page `page` of `total`. A deck whose screen reported builds
 * (`steps` above 0) adds the build; without builds the pill is the page count alone.
 * @param {{noun: string, page: number, total: number, step: number, steps: number}} n `step` of `steps` builds shown
 */
export function countLabel({ noun, page, total, step, steps }) {
  const pill = pageCount(page - 1, total);
  if (!steps) return { pill, name: `${noun} ${page} of ${total}` };
  return {
    pill: `${pill} · Build ${step} of ${steps}`,
    name: `${noun} ${page} of ${total}, build ${step} of ${steps}`,
  };
}

/** The way on without an account, beside the log-in. */
const SEND_FILE = { id: "send-file", label: "Send Files", kind: /** @type {const} */ ("secondary") };
/** Ends the session: every link stops working. */
export const END = { id: "end", label: "End", kind: /** @type {const} */ ("rose") };
export const TRY_AGAIN = { id: "retry", label: "Try Again", kind: /** @type {const} */ ("primary") };
const BACK = {
  id: "back",
  label: "See the Screen",
  kind: /** @type {const} */ ("primary"),
  href: "/s?mode=demo",
};
/** End, or with the way back to the demo screen after it. */
const endActions = (/** @type {PhoneFacts} */ f) => /** @type {PhoneAction[]} */ (f.back ? [END, BACK] : [END]);

/** A state with nothing to say or do yet: each spreads it. @type {PhoneCopy} */
export const BLANK = {
  title: "",
  quiet: false,
  name: "",
  body: "",
  files: "none",
  add: false,
  ends: false,
  actions: [],
  loading: false,
};

/**
 * Nobody is logged in: said here alone, for a code just scanned (core/early.js) and for a claim whose list was refused.
 * The demo stands beside Help (phone/ends.js). @param {string} send @param {string} logIn the two actions' ids @returns {PhoneCopy}
 */
export const notLoggedIn = (send, logIn) => ({
  ...BLANK,
  title: "Not Logged In",
  body: "You can still send files",
  actions: [
    { ...SEND_FILE, id: send },
    { id: logIn, label: "Log In", kind: "primary" },
  ],
  demo: true,
  face: ["log-in", "plain"],
});

/** A dead end whose own words never came (phone/ends.js did not load). @param {PhoneStateKey} key @param {PhoneFacts} f @returns {PhoneCopy} */
export const plainEnd = (key, f) =>
  key === "ended" || key === "canceled"
    ? { ...BLANK, plain: true, title: key === "ended" ? SESSION_ENDED : "Approval Canceled" }
    : {
        ...BLANK,
        plain: true,
        title: "Something Went Wrong",
        // A claim that failed is only in this page: a reload would lose its code.
        body: f.again ? "Check your connection, then try again" : "Reload this page",
        actions: [...(f.live ? [END] : []), ...(f.again ? [TRY_AGAIN] : [])],
      };

/**
 * Actions run in reading order side by side, the primary last; stacked, components.css puts the primary on top. Back, in
 * the top row, is the one way out before a session, so no state has a Cancel. Null for a dead end.
 * @param {PhoneStateKey} key
 * @param {PhoneFacts} f
 * @returns {PhoneCopy | null}
 */
export function phoneCopy(key, f) {
  const base = BLANK;
  const file = f.file ?? "your file";
  const disconnect = f.account ? [DISCONNECT] : [];
  // Held while a ticked file still uploads: the button fills as they send (phone/actions.js) and never half-approves (D10).
  const held = f.holding ?? 0;
  const APPROVE = held
    ? {
        id: "approve",
        label: "Uploading",
        kind: /** @type {const} */ ("primary"),
        disabled: true,
      }
    : {
        id: "approve",
        // With one tab for both it opens the files here, and Present is the next step (phone/list-first.js).
        label: f.own ? "Open" : "Present",
        kind: /** @type {const} */ ("primary"),
      };
  /** The list, from a code just scanned to Present; no title stands over it. */
  const room = {
    ...base,
    files: /** @type {const} */ ("list"),
    add: true,
  };
  switch (key) {
    case "checking":
      return { ...base, body: "Checking the code" };
    case "pick":
      return { ...room, files: "none", add: false };
    case "match":
      return { ...room, files: "skeleton", add: false };
    // With nothing to pick yet the list's one row is the Library's Add Files.
    case "empty":
    case "choose":
      // Present is always there, disabled until a row is ticked, so the panel never changes shape.
      return {
        ...room,
        actions: [...disconnect, { ...APPROVE, disabled: true }],
      };
    case "approve":
      return { ...room, actions: [...disconnect, APPROVE] };
    case "approving":
      return {
        ...room,
        add: false,
        actions: [{ ...APPROVE, label: f.own ? "Opening…" : "Presenting…" }],
        loading: true,
      };
    case "first_use":
      if (!f.graph) return notLoggedIn(SEND_FILE.id, "connect");
      return {
        ...base,
        title: "Connect Your OneDrive",
        body: "Your files come from there",
        actions: [SEND_FILE, { id: "connect", label: "Connect OneDrive", kind: "primary" }],
        face: ["log-in", "plain"],
      };
    case "opening":
    case "open":
      return {
        ...base,
        // Over a remote the title is for a screen reader alone: the slide is what the eye wants.
        ...(f.apart
          ? {
              title: key === "open" ? "Open on the Screen" : "Opening on the Screen",
              body: key === "open" ? "Control it from the computer" : "If it waits, click Open there",
              face: ["monitor", "plain"],
            }
          : { title: "This Screen", quiet: true }),
        files: "items",
        ends: true,
        actions: endActions(f),
      };
    case "open_fallback":
      return {
        ...base,
        title: "The File Didn't Open",
        body: "Tap Download on the screen",
        ends: true,
        actions: [END],
        face: ["file-x", "error"],
      };
    case "pdf_fallback":
      return {
        ...base,
        title: "Showing as a PDF",
        body: "Animations and videos won't play",
        ends: true,
        actions: [END],
        face: ["monitor", "warning"],
      };
    case "pdf_file":
      return {
        ...base,
        title: "PDF Opened on the Screen",
        name: file,
        ends: true,
        actions: [END],
        face: ["file-text", "plain"],
      };
    default:
      return null;
  }
}
