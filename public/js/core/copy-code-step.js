// What the code step (auth/code-entry.js), the passkey offer after it and the step-up say; they load on intent, and these words
// with them (rules: internal/design-copy.md).
export const CODE = {
  codeLabel: "Email Code",
  // One server answer for any failed code; local state picks one of these three.
  codeWrong: "That code didn't match, try again",
  codeExpired: "That code expired, ask for a new one",
  codeTries: "Too many tries, ask for a new code",
  codeWait: (/** @type {string} */ time) => `New code in ${time}`,
  paste: "Paste",
  codeNew: "New Code",
  codeSends: "It sends itself at the 6th digit",
  codeNone: "No code? Look in your spam folder",
  codeOther: "Another Email",
  offerTitle: "Skip the Code Next Time",
  offerLine: "Log in with your face, fingerprint or PIN",
  offerFailedTitle: "Passkey Not Saved",
  offerFailedLine: "You can add one in Account",
  goOn: "Continue",
  offerSave: "Save Passkey",
  notNow: "Not Now",
  stepTitle: "Confirm It's You",
  stepPasskey: "Use Passkey",
  stepRefused: "That passkey didn't work",
  stepCode: "Email Me a Code",
};
