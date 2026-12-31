// What the code step (auth/code-entry.js), the passkey offer after it and the step-up say; they load on intent, and these words
// with them (rules: internal/design-copy.md).
export const CODE = {
  codeLabel: "Email Code",
  // One server answer for any failed code; local state picks one of these three.
  codeWrong: "Wrong Code",
  codeExpired: "Code Expired",
  codeTries: "Get a New Code",
  codeShort: "Enter All 6 Digits",
  codeHint: "6-Digit Code",
  paste: "Paste",
  pasteNone: "No Code Copied",
  codeNew: "New Code",
  codeAgain: "New Code Sent",
  codeSpam: "Check spam too",
  offerTitle: "Skip the Code Next Time",
  offerLine: "Use your face, finger or PIN",
  offerFailedTitle: "Passkey Not Saved",
  offerFailedLine: "You can add one in Settings",
  goOn: "Continue",
  offerSave: "Save Passkey",
  notNow: "Not Now",
  stepTitle: "Confirm It's You",
  stepPasskey: "Use Passkey",
  stepRefused: "That passkey didn't work",
  stepCode: "Email Me a Code",
};
