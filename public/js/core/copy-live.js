// What the account page's On a Screen Now card says (auth/screens.js; rules: internal/design-copy.md).
export const LIVE = {
  title: "On a Screen Now",
  name: (/** @type {string} */ name, /** @type {number} */ more) => (more > 0 ? `${name} and ${more} more` : name),
  file: "A File",
  since: (/** @type {string} */ ago) => `Started ${ago}`,
  unknown: "Couldn't check your screens",
  end: "End",
  endLine: "Your files leave that screen",
  /** @type {[string, string]} */
  endFailed: ["Couldn't End the Session", "Try again"],
};
