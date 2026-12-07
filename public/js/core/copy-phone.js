// The phone's strings.
/** @import {PhoneStateKey} from "../../../src/shared/protocol.ts" */
/** @import {PhoneAction, PhoneCopy, PhoneFacts} from "../types.js" */

import { BLOCKED, DOWN, OFFLINE_LINE, OFFLINE_TITLE, SESSION_ENDED, SUPPORT, TYPED_WRONG } from "../shared/errors.js";
import { VERIFIED } from "./verified.js";

/** The waitlist form, as content/site.json names it; each link adds its ?source=. */
export const WAITLIST_FORM = "https://tally.so/r/Yj4KAN";
export const MAIL_SUBJECT = "bloop isn't responding";

const ENTER_CODE = { id: "code", label: "Enter the Code", kind: /** @type {const} */ ("primary"), href: "/code" };
/** Revokes the stored OneDrive access (/api/me/disconnect). */
const DISCONNECT = { id: "disconnect", label: "Disconnect OneDrive", kind: /** @type {const} */ ("text") };

/**
 * The preview's count pill and its accessible name for page `page` of `total`. A deck whose screen reported builds
 * (`steps` above 0) adds the build; without builds the pill is the page count alone.
 * @param {{noun: string, page: number, total: number, step: number, steps: number}} n `step` of `steps` builds shown
 */
export function countLabel({ noun, page, total, step, steps }) {
  if (!steps) return { pill: `${page} / ${total}`, name: `${noun} ${page} of ${total}` };
  return {
    pill: `${page} of ${total} · Build ${step} of ${steps}`,
    name: `${noun} ${page} of ${total}, build ${step} of ${steps}`,
  };
}

/**
 * An added file's second line until it is ready (design-surfaces.md, Phone: Add a File): what the phone does to it
 * first, then the share sent (rounded as the loader's aria-valuenow, but never 100 before the server answers); a
 * failed or refused one says why. A ready file keeps the type and size line.
 * @param {import("../types.js").AddRec} a
 */
export function addLine(a) {
  const { state, fraction, kind } = a;
  if (state === "waiting") return "Waiting for Network";
  if (state === "checking") return "Checking";
  // Staged on the server, no bytes here after a reload: choosing the same file again resumes it (D22).
  if (state === "paused") return "Paused, Choose the File Again";
  if (state === "failed" || state === "refused") return a.reason;
  if (state === "preparing")
    return kind === "photo" ? "Compressing" : kind === "video" ? "Removing location" : "Uploading";
  if (!fraction) return "Uploading";
  return fraction >= 1 ? "Finishing" : `${Math.min(99, Math.round(fraction * 100))}% sent`;
}

/** The list's own closing row. */
const SEND_FILE = { id: "send-file", label: "Add a File", kind: /** @type {const} */ ("text") };
const CANCEL = { id: "cancel", label: "Cancel", kind: /** @type {const} */ ("secondary") };
const DONE = { id: "done", label: "Done", kind: /** @type {const} */ ("primary") };
/** A demo's end leads to the waitlist, in the same tab; Done steps back to secondary. */
const WAITLIST = {
  id: "waitlist",
  label: "Join the Waitlist",
  kind: /** @type {const} */ ("primary"),
  href: `${WAITLIST_FORM}?source=phone`,
  waitlist: true,
};
const resultActions = (/** @type {PhoneFacts} */ f) =>
  /** @type {PhoneAction[]} */ (f.demo ? [{ ...DONE, kind: "secondary" }, WAITLIST] : [DONE]);
const TRY_AGAIN = { id: "retry", label: "Try Again", kind: /** @type {const} */ ("primary") };
/** Ends the session, as End did: every link stops working. */
const REVOKE = { id: "end", label: "Revoke", kind: /** @type {const} */ ("rose") };
const BACK = {
  id: "back",
  label: "See It on the Screen",
  kind: /** @type {const} */ ("primary"),
  href: "/s?mode=demo",
};
/** In an approved session a failure keeps Revoke. */
const retryActions = (/** @type {PhoneFacts} */ f) =>
  /** @type {PhoneAction[]} */ (f.revoking ? [REVOKE] : f.live ? [REVOKE, TRY_AGAIN] : [TRY_AGAIN]);
/** Revoke, or with the way back to the demo screen after it, which then takes the primary (app.css wraps it above). */
const revokeActions = (/** @type {PhoneFacts} */ f) =>
  /** @type {PhoneAction[]} */ (f.back ? [REVOKE, BACK] : [REVOKE]);

/**
 * Actions run in reading order side by side, the primary last (Cancel then Approve); stacked, app.css puts the
 * primary on top.
 * @param {PhoneStateKey} key
 * @param {PhoneFacts} f
 * @returns {PhoneCopy}
 */
export function phoneCopy(key, f) {
  const base = {
    title: "",
    quiet: false,
    name: "",
    body: "",
    room: false,
    files: /** @type {PhoneCopy["files"]} */ ("none"),
    add: false,
    ends: false,
    scope: "",
    warn: "",
    actions: /** @type {PhoneAction[]} */ ([]),
    loading: false,
  };
  const file = f.file ?? "your file";
  // A room with no name (unregistered) has none here either: the title says "This Screen".
  const to = (/** @type {string} */ word) => (f.room ? ` ${word} ${f.room}` : "");
  const disconnect = f.account ? [DISCONNECT] : [];
  // A demo's match digits ride on the button that commits: the person compares them with the screen. One device has
  // nothing to compare, and a live phone compared them in the pick.
  const match = f.back || !f.demo ? null : f.match;
  const code = match ? ` (${match})` : "";
  const aria = (/** @type {string} */ verb) => (match ? { aria: `${verb}, code ${match} on the screen` } : {});
  // Held while a ticked file still uploads: it says how many are left and never half-approves (D10).
  const held = f.holding ?? 0;
  const APPROVE = held
    ? {
        id: "approve",
        label: `${held} Still Uploading`,
        kind: /** @type {const} */ ("primary"),
        disabled: true,
      }
    : {
        id: "approve",
        label: `Approve${code}`,
        kind: /** @type {const} */ ("primary"),
        ...aria("Approve"),
      };
  // A live phone's line: it approves one file.
  const accountLine = VERIFIED.accountNeverReaches
    ? "Only the file you select goes to the screen. The screen never gets your account."
    : "Only the file you select goes to the screen.";
  /** The room as the title over the list (pick to approving); an unregistered one has no name `[V-7]`. */
  const room = {
    ...base,
    title: f.room || "This Screen",
    room: true,
    files: /** @type {const} */ ("list"),
    add: true,
  };
  switch (key) {
    case "checking":
      return { ...base, body: "Checking the code." };
    case "pick":
      return { ...room, files: "none", add: false, body: "Tap the screen's number, then choose your files." };
    case "match_wrong":
      return {
        ...base,
        title: "That Wasn't the Screen's Number",
        body: "Scan the screen again, or type its code.",
        actions: [ENTER_CODE],
      };
    case "match":
      return { ...room, files: "skeleton", add: false };
    case "choose":
      // Approve shows from the first list, disabled until a row is ticked, so the panel never changes shape.
      return { ...room, actions: [...disconnect, CANCEL, { ...APPROVE, disabled: true }] };
    case "approve":
      return { ...room, scope: accountLine, actions: [...disconnect, CANCEL, APPROVE] };
    case "approve_demo":
      return { ...room, actions: [CANCEL, APPROVE] };
    case "unregistered":
      return {
        ...room,
        warn: "This room isn't registered. Only approve if you can see the screen in front of you.",
        scope: accountLine,
        actions: [...disconnect, CANCEL, APPROVE],
      };
    case "approving":
      return {
        ...room,
        add: false,
        scope: f.demo ? "" : accountLine,
        actions: [CANCEL, { ...APPROVE, label: "Approving..." }],
        loading: true,
      };
    case "first_use":
      return {
        ...base,
        title: "Connect Your OneDrive",
        body: VERIFIED.oneDriveOnce
          ? "bloop reads your files from OneDrive. You do this once, on this phone."
          : "bloop reads your files from OneDrive.",
        room: true,
        actions: [SEND_FILE, CANCEL, { id: "connect", label: "Connect OneDrive", kind: "primary" }],
      };
    case "needs_admin":
      return {
        ...base,
        title: "Your IT Must Approve bloop",
        body: "Ask your IT team to approve it, then scan again.",
        actions: [DONE],
      };
    case "empty":
      return {
        ...base,
        title: "No Files Found",
        body: "Save a file to OneDrive, then scan again.",
        actions: [SEND_FILE, DONE],
      };
    case "guest_add":
      // A guest has no list and no Approve: its files wait for the screen's tap.
      return {
        ...room,
        body: f.added
          ? "Waiting for approval on the screen."
          : `Add files from this ${f.back ? "device" : "phone"}. Only these files go to the screen.`,
        actions: f.added ? (f.back ? [CANCEL, BACK] : [CANCEL]) : [],
      };
    case "guest_pass_needed":
      return {
        ...base,
        title: "Get a Guest Link First",
        body: "Open it on this phone, then scan the code again.",
        actions: [DONE],
      };
    case "guest_off":
      return {
        ...base,
        title: "This Room Can't Take Files",
        body: "Files from phones are off here. Ask your IT team to turn them on.",
        actions: [DONE],
      };
    case "opening":
    case "open":
      return {
        ...base,
        // The page always names its room, for a screen reader alone: the list is what the eye wants.
        title: f.room || "This Screen",
        quiet: true,
        files: "items",
        ends: VERIFIED.autoEnd,
        actions: revokeActions(f),
      };
    case "open_fallback":
      return {
        ...base,
        title: "PowerPoint Didn't Open",
        body: "Tap Download on the screen to open it there.",
        actions: [REVOKE],
      };
    case "pdf_fallback":
      return {
        ...base,
        title: `Showing a PDF${to("on")}`,
        body: "PowerPoint can't open it there. Animations and videos won't play.",
        actions: [REVOKE],
      };
    case "pdf_file":
      return { ...base, title: `PDF Opened${to("on")}`, body: file, actions: [REVOKE] };
    case "ended":
      return {
        ...base,
        title: SESSION_ENDED,
        body: VERIFIED.endedLink
          ? "The screen's link to your file has stopped working."
          : f.demo
            ? ""
            : "Close PowerPoint on the room PC and delete any download there.",
        actions: resultActions(f),
      };
    case "canceled":
      return { ...base, title: "Approval Canceled", body: "Nothing was shared.", actions: resultActions(f) };
    case "expired":
      return {
        ...base,
        title: f.nocode ? "Scan the Code" : "This Code Has Expired",
        body: f.nocode ? "Point your phone camera at the code." : "Scan the new code on the screen.",
        actions: [ENTER_CODE],
      };
    case "taken":
      return {
        ...base,
        title: "This Code Was Already Used",
        body: "Scan the new code on the screen.",
        actions: [ENTER_CODE],
      };
    case "typed_wrong":
      return { ...base, title: "Check the Code", body: TYPED_WRONG, actions: [ENTER_CODE] };
    case "offline":
      return {
        ...base,
        title: OFFLINE_TITLE,
        body: OFFLINE_LINE,
        actions: retryActions(f),
      };
    case "rate_limited":
      return {
        ...base,
        title: "Too Many Scans Right Now",
        body: "Wait a minute, then scan the code again.",
        actions: [DONE],
      };
    case "busy":
      return {
        ...base,
        title: "bloop Can't Take Files Now",
        body: "Try again in a few minutes.",
        actions: [DONE],
      };
    case "network_blocked":
      return { ...base, title: BLOCKED, body: "Switch to mobile data, then try again.", actions: retryActions(f) };
    case "service_down":
      return {
        ...base,
        title: "bloop Isn't Responding",
        body: DOWN,
        // Plain, so it works with bloop down; phone.js adds the facts on the way to it.
        actions: [
          {
            id: "mail",
            label: "Email bloop",
            kind: "text",
            href: `mailto:${SUPPORT}?subject=${encodeURIComponent(MAIL_SUBJECT)}`,
          },
          ...retryActions(f),
        ],
      };
    case "framed":
      return { ...base, title: "Open This Page Directly" };
    default:
      return {
        ...base,
        title: "Unable to Open Your File",
        body: "Check the file opens on your phone, then try again.",
        actions: retryActions(f),
      };
  }
}
