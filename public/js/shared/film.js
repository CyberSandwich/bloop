// Where a film on the stage is. One rule for the server, the phone and the big screen: each counts on from the server's
// clock, whose `now` every view carries, so nobody has to say each second where it is.
/** @import {Shown} from "../../../src/shared/protocol.ts" */
import { tuneOf } from "./session.js";

/** @typedef {Pick<Shown, "play" | "black"> & {time?: number | undefined, since?: number | undefined, length?: number | undefined}} Clock */

/** The longest place and length a film may have, in seconds. */
export const MAX_SECONDS = 1_000_000;

/** Whether the film moves: it plays, and no black is over it. @param {Clock} shown */
export const moves = (shown) => tuneOf(shown).play && !shown.black;

/**
 * The second a film is at: `time` as of `since`, and what has passed since while it moves, never past its end.
 * @param {Clock} shown
 * @param {number} now the server's clock, ms
 * @returns {number | undefined} undefined: nobody has said where it is
 */
export function filmAt(shown, now) {
  const { time, since, length = MAX_SECONDS } = shown;
  if (time === undefined) return undefined;
  const gone = moves(shown) && since !== undefined ? Math.max(0, now - since) : 0;
  return Math.min(Math.round(time * 1000 + gone) / 1000, length);
}
