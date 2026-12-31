// The room screen's strings.
/** @import {ScreenStateKey} from "../../../src/shared/protocol.ts" */
/** @import {ScreenControl, ScreenCopy, ScreenFacts} from "../types.js" */
import { OFFLINE_TITLE, SESSION_ENDED } from "../shared/errors.js";

export const CANT_PLAY = { title: "Video Can't Play Here", line: "Download it to watch it" };
/** A deck still converting, said while its shimmer stands where its pages will be. */
export const PREPARING = "Preparing Slides";
/** The animated player's frame, for a screen reader (viewer-animated.js). */
export const ANIMATED_TITLE = "Animated Slides";
/** The report link under a live file on stage. */
export const REPORT = "Report";
/** What End asks before it ends the session (core/ask.js), here and on the phone. */
export const END_QUESTION = {
  title: "End This Session?",
  action: "End Session",
};

/** A deck's own glyph, a sheet for any other file. @param {string} name @returns {"presentation" | "file-text"} */
const glyphOf = (name) => (/\.(pp[st]x?|pot[xm]?|key|odp)$/i.test(name) ? "presentation" : "file-text");

const CONNECTED = "Connected";
/** @type {ScreenCopy["face"]} */
const CONNECTED_FACE = ["circle-check", "success"];

/**
 * @param {ScreenStateKey | "resting"} key `resting`: a session is open and nothing fills the screen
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
      return {
        ...base,
        heading: "Scan to Present",
        controls: f.demo ? ["here"] : [],
      };
    case "scanned":
    case "choosing":
      return {
        ...base,
        controls: ["start_over"],
        // A claim of the build before this one has yet to pick the number; else the word alone: what connected may be a
        // phone, a tablet or another computer.
        ...(f.match ? { heading: `Tap ${f.match} on Your Phone` } : { heading: CONNECTED, face: CONNECTED_FACE }),
      };
    case "approved":
      return {
        ...base,
        heading: "Opening",
        line: file,
        named: file,
        controls: END,
        face: [glyphOf(file), "plain"],
      };
    case "opening":
      return {
        ...base,
        heading: !f.openMode || f.openMode === "protocol" ? "Opening in PowerPoint" : "Opening",
        line: f.click
          ? `Click Open to ${!f.openMode || f.openMode === "protocol" ? "start PowerPoint" : "show it"}`
          : file,
        ...(!f.click && { named: file }),
        controls: ["end", "download"],
        face: [glyphOf(file), "plain"],
      };
    case "open":
      return {
        ...base,
        // Only a protocol launch put it in PowerPoint; a fetch with no launch report says no more than it knows. A window
        // the browser refused still waits for its click.
        heading: f.openMode === "protocol" ? "Open in PowerPoint" : f.click ? "Opening" : "Opened",
        line: f.endsAt ? `${file}, ends at ${f.endsAt}` : file,
        named: file,
        controls: ["end", "download"],
        face: [glyphOf(file), "plain"],
      };
    case "open_fallback":
      return {
        ...base,
        // Any file whose window or app did not open, or that somebody chose to download.
        heading: "The File Didn't Open",
        line: "Download it, then open it there",
        controls: ["download", "pdf", "end"],
        face: ["file-x", "error"],
      };
    case "pdf_fallback":
      return {
        ...base,
        heading: "Showing as a PDF",
        line: "Animations and videos won't play",
        controls: END,
        face: ["monitor", "warning"],
      };
    case "pdf_file":
      return {
        ...base,
        // Its name says what it is.
        heading: "Opened",
        line: file,
        named: file,
        controls: END,
        face: ["file-text", "plain"],
      };
    // A count and nothing else: the room never learns a name, type or picture before the tap (DROP-17).
    case "resting":
    case "files_waiting": {
      const n = f.waiting ?? 0;
      return {
        ...base,
        // The same card, further on. The other device puts them on the screen: there is nothing to press here.
        heading: CONNECTED,
        line: `${n} ${n === 1 ? "file" : "files"} added`,
        controls: key === "resting" ? END : ["start_over"],
        face: CONNECTED_FACE,
      };
    }
    case "ended":
      return {
        ...base,
        heading: SESSION_ENDED,
        controls: f.demo ? ["get_started"] : [],
        ...endedWords(f),
      };
    case "offline":
      return {
        ...base,
        heading: OFFLINE_TITLE,
        line: f.inSession ? "Reconnecting, you can still end from the other device" : "Reconnecting by itself",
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
        // What this screen asks for while it holds a file is to open it, so any refusal then but Back's is about the
        // file. The rest name what they know. It goes back by itself.
        ...(f.errored === "open" || (f.errored === "other" && f.file)
          ? {
              heading: "Couldn't Open Your File",
              line: "Going back in a moment",
              face: /** @type {const} */ (["file-x", "error"]),
            }
          : {
              heading: f.errored === "restart" ? "Couldn't Start Over" : "Something Went Wrong",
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

/** Why the session ended, and what a live PC may still hold, which no page can clean: the line under Session Ended. */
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
