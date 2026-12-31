// What the account page's On a Screen Now card says (auth/screens.js; rules: internal/design-copy.md).
import { MINUTE_MS } from "../shared/units.js";
import { OFFLINE_HOLD_MS } from "./timing.js";

export const LIVE = {
  title: "On a Screen Now",
  name: (/** @type {string} */ name, /** @type {number} */ more) => (more > 0 ? `${name} and ${more} more` : name),
  file: "A File",
  since: (/** @type {string} */ ago) => `Started ${ago}`,
  unknown: "Couldn't check your screens",
  end: "End",
  /** `late`: the screen does not follow the phone; offline, it keeps the slide it has. Else the title says it all. @param {boolean} [late] */
  endLine: (late) =>
    late ? `That screen isn't answering, the slide may stay up to ${OFFLINE_HOLD_MS / MINUTE_MS} minutes more` : "",
  /** @type {[string, string]} */
  endFailed: ["Couldn't End the Session", "Try again"],
};
