// The dead ends of an invite: what each says, its face (core/message.js) and its one way on, a link or what the page runs.
// Lazy (invite.js asks for it beside the invite), so the first load carries an invite's own words alone (copy-invite.js).
/** @import {Face} from "../types.js" */
import { LASTS } from "../shared/support.js";
import { COPY, LOG_OUT } from "./copy-auth.js";
import { INVITE } from "./copy-invite.js";
import { WAITLIST, WAITLIST_FORM } from "./waitlist.js";

/** @typedef {{title: string, line: string, face: Face, label: string, link?: Record<string, string>, run?: "again" | "leave"}} InviteEnd */

const LOG_IN = { label: COPY.signInTitle, link: { href: "/signin", "data-feature": "invite-login" } };

/** A used invite's owner has an account, so Log In is the way on; used, expired and unknown read alike. @type {InviteEnd} */
const DEAD = { title: "This Invite Isn't Valid", line: "Ask for a new one", ...LOG_IN, face: ["ticket-x", "error"] };

/** By the server's refusal. An invite whose owner has joined since reads as a used one. @type {Record<string, InviteEnd>} */
const REFUSED = {
  invite_dead: DEAD,
  already_member: DEAD,
  // An address the server does not admit now, which may be for a while only, so it names no cause. The same request would be
  // refused again, so the way on is the waitlist, as where Sign Up is closed.
  invite_not_admitted: {
    title: "You Can't Join Yet",
    line: "Ask the person who invited you",
    label: WAITLIST,
    link: {
      href: `${WAITLIST_FORM}?source=invite`,
      target: "_blank",
      rel: "noopener",
      "data-waitlist": "",
      "data-feature": "invite-waitlist",
    },
    face: ["ticket", "warning"],
  },
  // A member's session came with the request; whose the invite is, the page is not told.
  invite_refused: {
    title: "You're Already Logged In",
    line: "Log out to use this invite",
    label: `${LOG_OUT.title} and Continue`,
    run: "leave",
    face: ["users-round", "warning"],
  },
};

/** The end a refusal names; none for what leaves the invite open. @param {string | undefined} error */
export const refused = (error) => REFUSED[error ?? ""];

/** Opened with no token: the invite may be good, only the email still has its link. @type {InviteEnd} */
export const NO_TOKEN = {
  title: INVITE.trouble,
  line: "Open the email's link again",
  ...LOG_IN,
  face: ["ticket", "warning"],
};

/** Why an invite could not be read. The button says to try again: the line says what else helps. @param {string | undefined} error @returns {InviteEnd} */
export function unread(error) {
  /** @type {Record<string, [string, ...Face]>} */
  const why = {
    offline: ["Check your connection", "wifi-off", "warning"],
    rate_limited: [COPY.limited, "hourglass", "warning"],
    network_blocked: [COPY.blocked, "shield-x", "error"],
  };
  const [line, ...face] = why[error ?? ""] ?? [LASTS, "cloud-off", "error"];
  return { title: INVITE.trouble, line, label: COPY.tryAgain, run: "again", face };
}
