// What the Invites tab of /admin says besides its HTML (rules: internal/design-copy.md).
/** The names of the other sections, which the page shows before their words come (copy-admin.js takes them from here). */
export const SECTION_NAMES = {
  members: "Members",
  reports: "Reports",
  publicPages: "Public",
  spend: "Spend",
  settings: "Settings",
  help: "Help",
  usage: "Usage",
};

export const INVITES = {
  /** Why an address gets no invite, new or sent again, by code. @type {Record<string, [string, string]>} */
  fails: {
    invite_cap: ["Invite Limit Reached", ""],
    invite_refused: ["Address Blocked", ""],
    already_member: ["Already a Member", ""],
  },
  cap: (/** @type {number} */ used, /** @type {number} */ limit) => `${used} of ${limit} places taken`,
  inviteUnmailed: "The invite email wasn't sent, copy the link and send it yourself",
  inviteLink: "Invite link, shown once",
  copy: "Copy Link",
  copied: "Copied",
  more: "More",
  resend: "Resend",
  revoke: "Revoke",
  revokeAsk: "Revoke This Invite?",
  revokeLine: "Its link stops working at once",
  title: "Invites",
  none: "No invites yet",
  expires: (/** @type {string} */ day) => `Expires ${day}`,
  expired: (/** @type {string} */ day) => `On ${day}`,
  /** What any tab says where the proof that was given is not enough: an emailed code, or a passkey of today (src/worker/auth/member.ts requireStepUp). @type {[string, string]} */
  proof: ["Passkey Needed", "Use a passkey you added at least a day ago"],
};
