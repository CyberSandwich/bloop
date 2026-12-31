// Who won a game of chess and how, in words. Pure and without chess.js.
/** @import {Clock} from "../kit/clock.js" */
/** @import {End} from "./rules.js" */
import { fallen } from "../kit/clock.js";

/**
 * What `see` in rules.js answers. `place`: the board part of a FEN; `last`: "e2e4"; `count`: half moves; `said`: the last
 * move in notation; `claim`: the draw the side to move may claim. `legal` and `moves` are empty for the big screen.
 * @typedef {{place: string, last: string, count: number, said: string, check: boolean, end: End, clock: Clock | null, claim: End, legal: string[], moves: string}} Seen
 */
/** @typedef {{by: Exclude<End, ""> | "time", winner: 0 | 1 | null}} Outcome `winner`: 0 White, 1 Black, null a draw or no result */

export const SIDES = ["White", "Black"];

/** Whether `side` has its king alone: it cannot win, on time neither. @param {string} place @param {number} side */
const bare = (place, side) => !(side ? /[qrbnp]/ : /[QRBNP]/).test(place);

/** How the game ended; null while it runs. Time is over by the clock alone, without an act. @param {Seen} seen @param {number} now @returns {Outcome | null} */
export function outcome({ end, count, place, clock }, now) {
  const waiting = count % 2 ? 0 : 1;
  if (end) return { by: end, winner: end === "mate" || end === "resigned" ? waiting : null };
  const late = clock && fallen(clock, now);
  if (late === null) return null;
  const other = late ? 0 : 1;
  return { by: "time", winner: bare(place, other) ? null : other };
}

const WON = { mate: "by Checkmate", resigned: "by Resignation", time: "on Time" };
const DRAWN = {
  stalemate: "Draw by Stalemate",
  material: "Draw: Neither Side Can Mate",
  fivefold: "Draw by Repetition",
  threefold: "Draw by Repetition",
  50: "Draw by the 50-Move Rule",
  75: "Draw by the 75-Move Rule",
  agreed: "Draw by Agreement",
  length: "Stopped After 300 Moves",
  time: "Draw: Time Is Up, a King Alone Cannot Win",
};

/** "White Wins by Checkmate". @param {Outcome} o */
export const resultText = ({ by, winner }) =>
  winner === null
    ? DRAWN[/** @type {keyof typeof DRAWN} */ (by)]
    : `${SIDES[winner]} Wins ${WON[/** @type {keyof typeof WON} */ (by)]}`;
