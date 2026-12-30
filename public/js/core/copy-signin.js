// What only /signin says after its first paint (the shared strings are copy-auth.js, loaded by every auth page; this file is
// not, and no page loads it eagerly). A warning or a notice is a title and a line, a toast's two parts (rules:
// internal/design-copy.md).

/** @typedef {[string, string]} Words */
export const SIGNIN = {
  /** @type {Words} */
  warnEmpty: ["Email Needed", "Enter your email address"],
  /** @type {Words} */
  warnBad: ["Invalid Email", "Enter a valid email address"],
  /** @type {Words} */
  passkeyFailed: ["Passkey Didn't Work", "Use an email code"],
  /** @type {Words} */
  noCookies: ["Cookies Are Off", "Turn them on to log in"],
  /** @type {Words} */
  oidcFailed: ["Log In Failed", "Try again or use your email"],
  /** @type {Words} */
  inviteOnly: ["Bloop Is Currently Invite Only", "Join the waitlist to get an email when a place opens"],
  /** @type {Words} */
  signupFull: ["No Places Left", "Join the waitlist for the next one"],
  // The address as it was typed: the same words whether or not it has an account.
  sent: (/** @type {string} */ email) => `If ${email} can log in, a code is on its way`,
  oidcSent: "If that account can log in, a code is on its way to its email address",
  revertTitle: "Change Your Email Back?",
  revertLine: "Someone changed the email on your account, if it wasn't you, change it back",
  revertDone: "Your email is back, log in again",
  revertDead: "That link is no longer valid",
  revertGo: "Change It Back",
};
