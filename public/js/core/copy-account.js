// Every user-facing string of /account (rules: internal/design-copy.md): headings and buttons in Title Case with no period,
// lines as sentences. The sign-in strings it shares live in copy-auth.js, the admin tabs' in copy-admin.js.
import { LOG_OUT } from "./copy-auth.js";

/** The sign-in providers' names; brand names are not translated or re-cased. @type {Record<string, string>} */
export const PROVIDER = { google: "Google", microsoft: "Microsoft" };

export const ACCOUNT = {
  title: "Your Account",
  mail: "Email Bloop",

  pageTitle: "Your Page",
  pageNone: "No page yet",
  pageNoneLine: "A page of your own, for anyone",
  pageOn: "On",
  pageOff: "Off",
  pageOpen: "Open",
  pageMake: "Make One",

  signedInAs: (/** @type {string} */ email) => `Logged in as ${email}`,
  save: "Save",

  emailTitle: "Email",
  change: "Change",
  emailChange: "Change Email",
  emailNewLine: "A code goes to the new address, your other devices are logged out",
  emailSend: "Send Code",
  emailLabel: "Email",
  emailChanged: "Email Changed",
  emailChangedLine: "Your old address was told, it can undo this for 7 days",

  sessionsTitle: "Devices",
  sessionHere: "This Device",
  sessionOut: LOG_OUT.title,
  sessionOutAll: `${LOG_OUT.title} Everywhere`,
  sessionOutAllLine: "Every device, this one too, logs out",
  sessionMethod: (/** @type {string | null} */ method) =>
    method === "passkey" ? "Passkey" : method === "entra" ? "Microsoft" : (PROVIDER[method ?? ""] ?? "Email code"),
  sessionLine: (/** @type {string} */ method, /** @type {string} */ seen) => `${method} · Active ${seen}`,
  sessionUnknown: "Unknown device",

  passkeysTitle: "Passkeys",
  passkeysNone: "No passkeys yet, add one to log in with your face, fingerprint or PIN",
  passkeyAdd: "Add Passkey",
  passkeyRename: "Rename",
  passkeyRenameTitle: "Rename Passkey",
  passkeyNameLabel: "Passkey name",
  passkeyRemove: "Remove",
  passkeyRemoveTitle: "Remove This Passkey?",
  passkeyRemoveLine: "It can't log in anymore, you can still log in with an email code",
  passkeyLine: (/** @type {string} */ added, /** @type {string | null} */ used) =>
    used ? `Added ${added} · Used ${used}` : `Added ${added}`,
  passkeyOff: "This browser can't make a passkey",

  connectionsTitle: "Connected Accounts",
  connectionsNone: "Log in with a Google or Microsoft account instead of a code",
  connectionLine: (
    /** @type {string | null} */ email,
    /** @type {string} */ added,
    /** @type {string | null} */ used,
  ) => `${email ? `${email} · ` : ""}Added ${added}${used ? ` · Used ${used}` : ""}`,
  connect: (/** @type {string} */ name) => `Connect ${name}`,
  disconnect: "Disconnect",
  disconnectTitle: (/** @type {string} */ name) => `Disconnect ${name}?`,
  disconnectLine: "It can't log in anymore, you can still log in with an email code",
  connected: "Account Connected",
  connectedLine: "A notice was emailed",
  connectFailed: "Couldn't Connect Account",

  dataTitle: "Your Data",
  exportTitle: "Export",
  exportLine: (/** @type {string} */ size) => `${size ? `About ${size}: your` : "Your"} files and account records`,
  exportGoing: "Preparing Your Export",
  /** Why the export sent the member back, by its `#export=` word (src/worker/routes/library-export.ts). @type {Record<string, [string, string]>} */
  exportFail: {
    limit: ["Export Limit Reached", "Try again tomorrow"],
    busy: ["Export Already Running", ""],
    paused: ["Exports Are Paused", "Try again later"],
    failed: ["Couldn't Start the Export", "Try again"],
  },
  download: "Download",
  auditTitle: "Account Activity",
  auditLine: "Every log-in and change on your account",
  auditEmpty: "No Account Activity",

  deleteTitle: "Delete Account",
  deleteLine: (/** @type {number} */ days) =>
    `Your account, files and passkeys are deleted ${days} days after you ask: to cancel, log in before then and choose Cancel Deletion`,
  deleteAsk: "Delete Account?",
  deleteGo: "Delete Account",
  deletingTitle: "Deletion Scheduled",
  deletingLine: (/** @type {string} */ day) => `Your account and files are deleted on ${day}`,
  deletingCancel: "Cancel Deletion",
  restoreLate: "Too Late to Cancel",
  restoreLateLine: "The account is being deleted",
};
