// What only /signin says after its first paint (the shared strings are copy-auth.js, loaded by every auth page; this file is
// not, and no page loads it eagerly). A warning or a notice is a title and a line, a toast's two parts (rules:
// internal/design-copy.md).

/** @typedef {[string, string]} Words */
export const SIGNIN = {
  /** @type {Words} */
  warnEmpty: ["Email Needed", "Enter your email address"],
  /** @type {Words} */
  warnBad: ["Invalid Email", "Enter a valid email address"],
  usePassword: "Use Password",
  password: "Password",
  passwordLost: "Forgot Password?",
  /** @type {Words} */
  passwordEmpty: ["Password Needed", ""],
  /** @type {Words} */
  passwordWrong: ["Wrong Email or Password", ""],
  secondTitle: "Enter Your Code",
  secondLine: "Open your authenticator app",
  secondLabel: "Authenticator Code",
  /** @type {Words} */
  passkeyFailed: ["Passkey Didn't Work", "Use an email code"],
  /** @type {Words} */
  noCookies: ["Cookies Are Off", "Turn them on to log in"],
  /** @type {Words} */
  oidcFailed: ["Log In Failed", "Try again or use your email"],
  /** A provider button's name, as its mark alone is drawn. @type {Record<string, string>} */
  providers: {
    google: "Continue with Google",
    apple: "Continue with Apple",
    microsoft: "Continue with Microsoft",
    github: "Continue with GitHub",
  },
  /** @type {Words} */
  inviteOnly: ["Bloop Is Invite Only", "Get an email when it opens"],
  /** @type {Words} */
  signupFull: ["No Places Left", "You can join the waitlist"],
  // The address as it was typed: the same words whether or not it has an account.
  sent: (/** @type {string} */ email) => email,
  oidcSent: "If your email works, expect a code",
  // After it while sign-up is on; then while codes go to accounts and invites alone, and while none goes out. For every address alike.
  sentWait: (/** @type {string} */ who) =>
    `If ${who} can be used, a code is on its way. New accounts may have to wait when many sign up, try again later`,
  sentKnown: (/** @type {string} */ who) =>
    `If ${who} has an account or an invite, a code is on its way. New accounts have to wait, try again later`,
  sentNone: "Codes can't be sent right now, try later",
  revertTitle: "Change Your Email Back?",
  revertLine: "Not you? Undo it",
  revertDone: "Your email is back, log in again",
  /** @type {Words} */
  revertDead: ["Link No Longer Valid", ""],
  revertGo: "Change It Back",
};
