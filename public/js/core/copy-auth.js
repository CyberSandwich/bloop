// The strings /signin, /invite, /restricted, /admin and /account share (rules: internal/design-copy.md): headings and buttons in
// Title Case with no period, lines as sentences. What only
// /signin or /invite says is in copy-signin.js and copy-invite.js.
import { BLOCKED, OFFLINE_LINE, TRY_LATER } from "../shared/lines.js";

/** What leaving an account is called on every page. Three mails name the account page's button too: src/worker/auth/templates.ts. */
export const LOG_OUT = { title: "Log Out", line: "Log out" };

export const COPY = {
  checking: "Checking…",
  cancel: "Cancel",
  signInTitle: "Log In",
  codeTitle: "Check Your Email",
  tryAgain: "Try Again",
  emailInvalid: "Enter a valid email address",
  offline: OFFLINE_LINE,
  blocked: "Something on this network blocked Bloop",
  limited: "Too many tries, wait a minute",
  down: "Bloop isn't responding, try again in a moment",
  /** A bot check the server did not accept (`turnstile_failed`): each try asks the widget for a new token. */
  checkFailed: "The bot check didn't pass, try again",
  /** The Terms line (auth/terms.js), its two links named. signin.html's first paint carries the same words. */
  confirm: "By continuing you confirm you are 18 or over and accept the ",
  terms: "Terms",
  and: " and ",
  privacy: "Privacy Notice",
  /** The next step of a toast that has no cause to name. */
  tryLine: "Try again",
  /** A refused request's toast by its cause: the reason is the title, a line only where it adds a next step. Offline is the shared toast. @type {Record<string, [string, string]>} */
  fail: {
    email_invalid: ["Invalid Email", ""],
    rate_limited: ["Too Many Tries", "Wait a minute"],
    service_down: ["Bloop Isn't Responding", TRY_LATER],
    internal: ["Bloop Isn't Responding", TRY_LATER],
    network_blocked: [BLOCKED, ""],
    turnstile_failed: ["Bot Check Didn't Pass", "Try again"],
  },
  /** For a cause the table does not name: a page's own fallback (the network, the service) or this. @type {[string, string]} */
  failOther: ["Didn't Work", "Try again"],
  /** @type {[string, string]} */
  failBlocked: [BLOCKED, ""],
};
