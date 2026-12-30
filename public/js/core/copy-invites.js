// What the Invites tab of /admin says besides its HTML (rules: internal/design-copy.md).
export const INVITES = {
  /** Why an address gets no invite, under its field, by code. @type {Record<string, string>} */
  refused: {
    invite_cap: "The invite limit is reached",
    invite_refused: "That address is blocked",
    already_member: "They already have an account",
  },
  /** The same for one sent again, as a toast. @type {Record<string, [string, string]>} */
  fails: {
    invite_cap: ["Invite Limit Reached", ""],
    invite_refused: ["That Address Is Blocked", ""],
    already_member: ["They Already Have an Account", ""],
  },
  cap: (/** @type {number} */ used, /** @type {number} */ limit) => `${used} of ${limit} places are taken`,
  inviteUnmailed: "The invite email wasn't sent, copy the link and send it yourself",
  inviteLink: "Invite link, shown once",
  copy: "Copy Link",
  copied: "Copied",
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
