// The phone's strings, the working states' alone: a dead end's are copy-ends.js, lazy.
/** @import {PhoneStateKey} from "../../../src/shared/protocol.ts" */
/** @import {PhoneAction, PhoneCopy, PhoneFacts} from "../types.js" */

import { SESSION_ENDED } from "../shared/errors.js";
import { VERIFIED } from "./verified.js";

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
    pill: `${page} / ${total} · Build ${step} of ${steps}`,
    name: `${noun} ${page} of ${total}, build ${step} of ${steps}`,
  };
}

/** The list's own closing row. */
const SEND_FILE = { id: "send-file", label: "Add a File", kind: /** @type {const} */ ("text") };
const CANCEL = { id: "cancel", label: "Cancel", kind: /** @type {const} */ ("secondary") };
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

/** A live room screen that is not registered, said from the list on (the choose and approve steps). */
const UNREGISTERED = "Only approve if you can see this screen in front of you";

/** A state with nothing to say or do yet: each spreads it. @type {PhoneCopy} */
export const BLANK = {
  title: "",
  quiet: false,
  name: "",
  body: "",
  files: "none",
  add: false,
  ends: false,
  scope: "",
  warn: "",
  actions: [],
  loading: false,
};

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
 * Actions run in reading order side by side, the primary last (Cancel then Approve); stacked, components.css puts the
 * primary on top. Null for a dead end.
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
        label: "Approve",
        kind: /** @type {const} */ ("primary"),
      };
  // A live phone's line.
  const accountLine = VERIFIED.accountNeverReaches
    ? "Only the files you select go to the screen, never your account"
    : "Only the files you select go to the screen";
  /** The list (pick to approving), with no title: the screen's number tile takes the heading's place. */
  const room = {
    ...base,
    files: /** @type {const} */ ("list"),
    add: true,
  };
  switch (key) {
    case "checking":
      return { ...base, body: "Checking the code" };
    case "pick":
      return {
        ...room,
        files: "none",
        add: false,
        actions: [CANCEL],
      };
    case "match":
      return { ...room, files: "skeleton", add: false };
    case "empty":
    case "choose":
      // Approve shows from the first list, disabled until a row is ticked, so the panel never changes shape. An empty
      // library is the same chooser: its list's one row is the Library's Add Files.
      return {
        ...room,
        // Once a number has matched, the warning waits for a ticked file ("unregistered"); with none matched it stands.
        ...(key === "choose" && f.matched && !f.demo && !held
          ? { body: "Select files to show" }
          : f.unregistered
            ? { warn: UNREGISTERED }
            : {}),
        actions: [...disconnect, CANCEL, { ...APPROVE, disabled: true }],
      };
    case "approve":
      return { ...room, scope: accountLine, actions: [...disconnect, CANCEL, APPROVE] };
    case "approve_demo":
      return { ...room, actions: [CANCEL, APPROVE] };
    case "unregistered":
      return {
        ...room,
        warn: UNREGISTERED,
        scope: accountLine,
        actions: [...disconnect, CANCEL, APPROVE],
      };
    case "approving":
      return {
        ...room,
        add: false,
        scope: f.demo ? "" : accountLine,
        actions: [CANCEL, { ...APPROVE, label: "Approving…" }],
        loading: true,
      };
    case "first_use":
      if (!f.graph)
        return {
          ...base,
          title: "Log In to Bloop",
          body: "Your files are in your account",
          actions: [SEND_FILE, CANCEL, { id: "connect", label: "Log In", kind: "primary" }],
        };
      return {
        ...base,
        title: "Connect Your OneDrive",
        body: VERIFIED.oneDriveOnce
          ? "Bloop reads your files from OneDrive, you do this once, on this phone"
          : "Bloop reads your files from OneDrive",
        actions: [SEND_FILE, CANCEL, { id: "connect", label: "Connect OneDrive", kind: "primary" }],
      };
    case "guest_add":
      // A guest has no list and no Approve: its files wait for the screen's tap.
      return {
        ...room,
        body: f.ready
          ? "Press Show on the room's screen to open your files"
          : `Add files from this ${f.back ? "device" : "phone"}, only these files go to the screen`,
        actions: f.added ? (f.back ? [CANCEL, BACK] : [CANCEL]) : [],
      };
    case "opening":
    case "open":
      return {
        ...base,
        // The title is for a screen reader alone: the list is what the eye wants.
        title: "This Screen",
        quiet: true,
        files: "items",
        ends: VERIFIED.autoEnd,
        actions: endActions(f),
      };
    case "open_fallback":
      return {
        ...base,
        title: "PowerPoint Didn't Open",
        body: "Tap Download on the screen to open it there",
        ends: VERIFIED.autoEnd,
        actions: [END],
      };
    case "pdf_fallback":
      return {
        ...base,
        title: "Showing a PDF on the Screen",
        body: "PowerPoint can't open it there, animations and videos won't play",
        ends: VERIFIED.autoEnd,
        actions: [END],
      };
    case "pdf_file":
      return { ...base, title: "PDF Opened on the Screen", body: file, ends: VERIFIED.autoEnd, actions: [END] };
    default:
      return null;
  }
}
