// How much one tap adds to a session (phone/soon.js), and so whether the room PC says it can (screen-watch.js).
import { MINUTE_MS } from "../shared/units.js";

export const MORE_MIN = 30;

/** The whole minutes a tap may add: the server stops at `latest`. @param {number} endsAt @param {number | null} latest */
export const moreMinutes = (endsAt, latest) =>
  Math.max(0, Math.min(MORE_MIN, Math.floor(((latest ?? Infinity) - endsAt) / MINUTE_MS)));
