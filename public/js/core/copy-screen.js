// The room screen's strings. A string marked [V-n] is gated by verified.js.
/** @import {ScreenStateKey} from "../../../src/shared/protocol.ts" */
/** @import {ScreenControl, ScreenCopy, ScreenFacts} from "../types.js" */
import { SESSION_ENDED } from "../shared/errors.js";
import { VERIFIED } from "./verified.js";

/** A claim's status, for screen readers only: the room screen shows the title and the match number alone. */
const WAITING_LINE = "Waiting for Approval";
export const CANT_PLAY = "This Video Can't Play Here";
/** A library deck still converting: its pages replace this line in place. */
export const PREPARING = "Preparing Slides";
/** The animated player's frame, for a screen reader (viewer-animated.js). */
export const ANIMATED_TITLE = "Animated Slides";
/** The report link under a live file on stage. */
export const REPORT = "Report";
/** What the logo asks before it ends the session (core/ask.js). */
export const END_QUESTION = {
  title: "End This Session?",
  line: "Your files leave this screen",
  action: "End Session",
};

/**
 * @param {ScreenStateKey} key
 * @param {ScreenFacts} f
 * @returns {ScreenCopy}
 */
export function screenCopy(key, f) {
  const file = f.file ?? "your file";
  /** @type {ScreenControl[]} */
  const END = ["end"];
  // In a session every state keeps End (and hides Back): a transient one (offline, an error) is no way out.
  const base = { line: "", controls: f.inSession ? END : [], alert: false };
  switch (key) {
    case "waiting":
      return { ...base, heading: "Scan to Present", controls: f.demo ? ["here"] : [] };
    case "scanned":
    case "choosing":
      return {
        ...base,
        // The number alone shows (screen.css); the line is for screen readers.
        heading: "",
        line: `${WAITING_LINE}, the number is ${f.match ?? ""}`,
        controls: ["start_over"],
      };
    case "approved":
      return {
        ...base,
        heading: "Approved",
        line: `Opening ${file}`,
        controls: END,
      };
    case "opening":
      return {
        ...base,
        heading: !f.openMode || f.openMode === "protocol" ? "Opening in PowerPoint" : "Opening",
        line: f.click
          ? `${file}: click Open to ${!f.openMode || f.openMode === "protocol" ? "start PowerPoint" : "show it"}`
          : file,
        controls: ["end", "download"],
      };
    case "open": {
      const ends = f.endsAt;
      const after = f.guest
        ? VERIFIED.guestDelete && ends
          ? `: Bloop deletes its copy when this ends at ${ends}, unless it's reported`
          : ""
        : VERIFIED.autoEnd && ends
          ? `: ends by itself at ${ends}`
          : "";
      return {
        ...base,
        // Only a protocol launch put it in PowerPoint; a fetch with no launch report says no more than it knows.
        heading: f.openMode === "protocol" ? "Open in PowerPoint" : "Opened",
        line: `${file}${after}`,
        controls: ["end", "download"],
      };
    }
    case "open_fallback":
      return {
        ...base,
        heading: "PowerPoint Didn't Open",
        line: "Download the file, then open it from Downloads",
        controls: ["download", "pdf", "end"],
      };
    case "pdf_fallback":
      return {
        ...base,
        heading: "Showing as a PDF",
        line: `${file}: PowerPoint can't open it on this PC, animations and videos won't play`,
        controls: END,
      };
    case "pdf_file":
      return {
        ...base,
        heading: "Opened as a PDF",
        line: `${file}`,
        controls: END,
      };
    // A count and nothing else: the room never learns a name, type or picture before the tap (DROP-17).
    case "files_waiting": {
      const n = f.waiting ?? 0;
      return {
        ...base,
        heading: `${n} ${n === 1 ? "File" : "Files"} Waiting`,
        line: "Show them when you're ready",
        controls: ["open", "start_over"],
      };
    }
    case "ended":
      return {
        ...base,
        heading: SESSION_ENDED,
        controls: f.demo ? ["waitlist"] : [],
        ...endedWords(f),
      };
    case "offline":
      return {
        ...base,
        heading: "Offline",
        line: f.inSession ? "Reconnecting, you can still end from your phone" : "Reconnecting by itself",
        face: ["wifi-off", "warning"],
      };
    // Until core/net-states.js is in, a plain line.
    case "service_down":
    case "network_blocked":
      return {
        ...base,
        heading: "Bloop Isn't Responding",
        line: "Trying again by itself",
        face: ["cloud-off", "error"],
      };
    case "rate_limited":
      return {
        ...base,
        heading: f.demo ? "No Demos Right Now" : "Bloop Is Busy",
        line: "Trying again by itself",
        face: ["hourglass", "warning"],
      };
    case "error":
      return {
        ...base,
        // Any refused tap lands here, and it goes back by itself: only a refused open names the file.
        ...(f.errored === "open"
          ? {
              heading: "Couldn't Open Your File",
              line: "Try opening it again in a moment",
              face: /** @type {const} */ (["file-x", "error"]),
            }
          : {
              heading: "That Didn't Work",
              line: "Going back in a moment",
              face: /** @type {const} */ (["triangle-alert", "error"]),
            }),
        alert: true,
      };
    case "demo_open":
      return { ...base, heading: file, controls: END };
  }
}

/** The end's line, and its face: something left on the PC is not done. @param {ScreenFacts} f @returns {Pick<ScreenCopy, "line" | "face">} */
function endedWords({ demo, endLine: own, left }) {
  if (left) return { line: own ?? "", face: ["monitor", "warning"] };
  const line = demo ? "That was the demo" : own ? `${own}, a new code is coming` : "A new code is coming";
  return { line, face: ["circle-check", "success"] };
}

/** Why the session ended, and what a live PC may still hold (residue.js BEYOND_REACH): the line under Session Ended. */
export function endLine(
  /** @type {import("../../../src/shared/protocol.ts").EndReason | null} */ reason,
  /** @type {{ppt: boolean, downloads: string[]}} */ left,
) {
  const [first, second, ...more] = left.downloads;
  const names = more.length ? `${first} and ${more.length + 1} more` : second ? `${first} and ${second}` : first;
  const line = [
    reason === "auto" ? "Time's up" : "",
    left.ppt ? "close PowerPoint to take your slides off this PC" : "",
    names ? `delete ${names} from Downloads before you leave` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}
