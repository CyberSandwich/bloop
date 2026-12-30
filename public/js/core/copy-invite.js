// What only /invite says (the strings it shares are copy-auth.js; rules: internal/design-copy.md).
import { LOG_OUT } from "./copy-auth.js";

export const INVITE = {
  trouble: "Can't Check This Invite",
  again: "Open the link in your email again",
  title: "You're Invited",
  for: (/** @type {string} */ address) => `This invite is for ${address}`,
  accept: "Accept",
  dead: "This Invite Isn't Valid",
  deadLine: "Ask for a new one, or log in if you already joined",
  later: "Can't Accept This Invite Now",
  laterLine: "Try again later, or ask who invited you",
  other: "You're Already Logged In",
  otherLine: `${LOG_OUT.line} to use this invite`,
  signOut: `${LOG_OUT.title} and Continue`,
};
