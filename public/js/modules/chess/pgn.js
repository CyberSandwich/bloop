// A game of chess as text to keep. Apart from result.js, since only the owner's phone gives it.
/** @import {Outcome} from "./result.js" */

/** The game as PGN, which every chess site and program opens. @param {string} moves as the state keeps them @param {Outcome | null} o */
export function gameText(moves, o) {
  const score = !o || o.by === "length" ? "*" : o.winner === null ? "1/2-1/2" : o.winner ? "0-1" : "1-0";
  const said = moves ? moves.split(" ").map((move, i) => (i % 2 ? move : `${i / 2 + 1}. ${move}`)) : [];
  return `[Event "Chess on Bloop"]\n[Result "${score}"]\n\n${[...said, score].join(" ")}\n`;
}
