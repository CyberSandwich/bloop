// The join page's dead ends: what each says, its face (core/message.js) and its one way on. Lazy (join.js).
/** @import {JoinWords} from "./copy-join.js" */
import { BLOCKED, OFFLINE_TITLE, SESSION_ENDED } from "../shared/errors.js";
import { LASTS } from "../shared/support.js";
import { SEATED } from "./copy-join.js";

const AGAIN = "Try Again";
/** @type {JoinWords} */
const CLOSED = {
  title: "This Code Isn't Open",
  line: "Check it, or ask for a new one",
  scan: true,
  face: ["scan-line", "warning"],
};
/** By the server's code, or the page's own `framed` and `side`. @type {Record<string, JoinWords>} */
const ENDS = {
  // No end: this phone sits, and a side of the game that came onto the stage is free.
  side: { title: SEATED.title, line: "Two people can play this game", go: "Play" },
  code_unknown: CLOSED,
  // This seat was emptied, alone or with all, and the code changed with it; the next one may not be up yet.
  pairing_invalid: { ...CLOSED, line: "Ask for a new code to join again" },
  screen_gone: { title: SESSION_ENDED, line: "You can close this page", face: ["circle-check", "success"] },
  // Bloop's own stop, or a share of openings used up, the network's or the owner's (contract, join): the line is true of each.
  join_paused: {
    title: "Joining Is Paused",
    line: "Try again later",
    go: AGAIN,
    face: ["hourglass", "warning"],
  },
  session_full: {
    title: "This Session Is Full",
    line: "A place may come free",
    go: AGAIN,
    face: ["users-round", "warning"],
  },
  // A scan is not counted.
  join_limited: {
    title: "Too Many Wrong Codes",
    line: "Scan the code on the screen",
    go: AGAIN,
    face: ["hourglass", "warning"],
  },
  // The page tries again by itself.
  rate_limited: { title: "Many Phones Are Joining", line: "Trying again", face: ["hourglass", "warning"] },
  offline: { title: OFFLINE_TITLE, line: "Check your connection", go: AGAIN, face: ["wifi-off", "warning"] },
  network_blocked: { title: BLOCKED, line: "Switch to mobile data", go: AGAIN, face: ["shield-x", "error"] },
  framed: { title: "Open This Page Directly", line: "", face: ["triangle-alert", "plain"] },
};
/** @type {JoinWords} */
const DOWN = { title: "Bloop Isn't Responding", line: LASTS, go: AGAIN, face: ["cloud-off", "error"] };

/** @param {string} why */
export const endWords = (why) => ENDS[why] ?? DOWN;
