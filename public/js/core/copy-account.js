// Every user-facing string of /account (rules: internal/design-copy.md): headings and buttons in Title Case with no period,
// lines as sentences. The sign-in strings it shares live in copy-auth.js, the admin tabs' in copy-admin.js.
import { LOG_OUT } from "./copy-auth.js";

/** The sign-in providers' names; brand names are not translated or re-cased. @type {Record<string, string>} */
export const PROVIDER = { google: "Google", microsoft: "Microsoft" };

export const ACCOUNT = {
  title: "Settings",
  mail: "Email Bloop",
  help: "Help",
  privacy: "Privacy",
  terms: "Terms",

  more: "More",
  on: "On",
  off: "Off",

  waysTitle: "Log In",
  change: "Change",

  sessionsTitle: "Devices",
  sessionHere: "This Device",
  sessionOut: LOG_OUT.title,
  sessionOutAll: `${LOG_OUT.title} All`,
  sessionMethod: (/** @type {string | null} */ method) =>
    method === "passkey" ? "Passkey" : method === "entra" ? "Microsoft" : (PROVIDER[method ?? ""] ?? "Email code"),
  sessionLine: (/** @type {string} */ method, /** @type {string} */ seen) => `${method} · Active ${seen}`,
  sessionUnknown: "Unknown device",

  passkey: "Passkey",
  passkeysNone: "Log in with your face, fingerprint or PIN",
  add: "Add",
  passkeyAdd: "Add Passkey",
  passkeyRename: "Rename",
  passkeyRemove: "Remove",
  passkeyLine: (/** @type {string} */ added, /** @type {string | null} */ used) =>
    used ? `Passkey · Used ${used}` : `Passkey · Added ${added}`,

  connectionLine: (
    /** @type {string | null} */ email,
    /** @type {string} */ added,
    /** @type {string | null} */ used,
  ) => `${email ? `${email} · ` : ""}${used ? `Used ${used}` : `Added ${added}`}`,
  connect: "Connect",
  disconnect: "Disconnect",

  dataTitle: "Account",
  screens: "On Screen",
  page: "Your Page",
  exportTitle: "Export",
  exportLine: (/** @type {string} */ size) => `Files and records${size ? `, about ${size}` : ""}`,
  download: "Download",
  storageTitle: "Limits",
  storage: "Storage",
  storageLine: (/** @type {string} */ used, /** @type {string} */ total) => `${used} of ${total}`,
  decks: "PowerPoints Today",
  decksLine: (/** @type {number | undefined} */ used, /** @type {number} */ most, /** @type {string} */ at) =>
    `${used === undefined ? `Up to ${most}` : `${used} of ${most}`} · Resets ${at}`,
  fileMax: "Largest File",
  auditTitle: "Account Activity",
  auditLine: "Every log-in and change",

  deleteTitle: "Delete Account",
  deleteGo: "Delete",
  deleteDays: (/** @type {number} */ days) => `You can cancel for ${days} days`,
  deletingTitle: "Deletion Scheduled",
  deletingLine: (/** @type {string} */ day) => `Everything is deleted on ${day}`,
  deletingCancel: "Cancel Deletion",
};
