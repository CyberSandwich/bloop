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
      // The room's name stays for screen readers (screen.css).
      return { ...base, heading: "Scan to Present", line: f.room, controls: f.demo ? ["here"] : [] };
    case "scanned":
    case "choosing":
      return {
        ...base,
        // The number alone shows (screen.css); the line is for screen readers.
        heading: "",
        line: `${WAITING_LINE}, your phone shows ${f.match ?? ""}`,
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
          ? `: bloop deletes its copy when this ends at ${ends}`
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
        line: f.endLine ?? "",
        controls: f.demo ? ["waitlist"] : [],
      };
    case "offline":
      return {
        ...base,
        heading: "Offline",
        line: f.inSession ? "Reconnecting, you can still end from your phone" : "Reconnecting",
      };
    // Until core/net-states.js is in, a plain line.
    case "service_down":
    case "network_blocked":
      return {
        ...base,
        heading: "Can't Reach bloop",
        line: "Trying again by itself",
      };
    case "rate_limited":
      return {
        ...base,
        heading: f.demo ? "Too Many Demos Right Now" : "Busy Right Now",
        line: "Trying again by itself",
      };
    case "error":
      return {
        ...base,
        heading: "Unable to Open Your File",
        line: "Try again on your phone",
        alert: true,
      };
    case "demo_open":
      return { ...base, heading: file, controls: END };
  }
}

/** Why the session ended, and what a live PC may still hold (residue.js BEYOND_REACH): the line under Session Ended. */
export function endLine(
  /** @type {import("../../../src/shared/protocol.ts").EndReason | null} */ reason,
  /** @type {{ppt: boolean, download: string | null}} */ left,
) {
  const line = [
    reason === "auto" ? "Time's up" : "",
    left.ppt ? "close PowerPoint to take your slides off this PC" : "",
    left.download ? `delete ${left.download} from Downloads before you leave` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}
