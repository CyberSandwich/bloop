// What an invite itself says (the strings /invite shares are copy-auth.js, its dead ends copy-invite-ends.js; rules:
// internal/design-copy.md).
export const INVITE = {
  trouble: "Can't Check This Invite",
  title: "You're Invited to Bloop",
  for: (/** @type {string} */ address) => `For ${address}`,
  accept: "Accept Invite",
};
