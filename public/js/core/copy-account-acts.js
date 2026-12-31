// What Settings says once something is pressed (copy-account.js has what stands on the page): questions and toasts.
export const ACTS = {
  save: "Save",
  emailChange: "Change Email",
  emailNewLine: "A code goes to the new address, your other devices are logged out",
  emailSend: "Send Code",
  emailLabel: "Email Address",
  emailChanged: "Email Changed",
  emailChangedLine: "Your old address was told, it can undo this for 7 days",
  sessionOutAllLine: "Every device, this one too, logs out",
  passkeyRenameTitle: "Rename Passkey",
  passkeyNameLabel: "Passkey name",
  passkeyRemoveTitle: "Remove This Passkey?",
  passkeyRemoveLine: "It can't log in anymore, you can still log in with an email code",
  disconnectTitle: (/** @type {string} */ name) => `Disconnect ${name}?`,
  disconnectLine: "It can't log in anymore, you can still log in with an email code",
  connected: "Account Connected",
  connectedLine: "A notice was emailed",
  connectFailed: "Couldn't Connect Account",
  exportGoing: "Preparing Your Export",
  /** Why the export sent the member back, by its `#export=` word (src/worker/routes/library-export.ts). @type {Record<string, [string, string]>} */
  exportFail: {
    limit: ["Export Limit Reached", "Try again tomorrow"],
    busy: ["Export Already Running", ""],
    paused: ["Exports Are Paused", "Try again later"],
    failed: ["Couldn't Start the Export", "Try again"],
  },
  auditEmpty: "No Account Activity",
  deleteLine: (/** @type {number} */ days) =>
    `Your account, files and passkeys are deleted ${days} days after you ask: to cancel, log in before then and choose Cancel Deletion`,
  deleteAsk: "Delete Account?",
  restoreLate: "Too Late to Cancel",
  restoreLateLine: "The account is being deleted",
};
