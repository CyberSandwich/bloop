// Chess: chess.js judges each move, this file keeps the game, its endings and its clock. Nothing else imports chess.js.
// A game is its moves, played again from the start whenever it is read: a position from outside is never trusted.
/** @import {Rules} from "../contract.js" */
/** @import {Move} from "../../vendor/chessjs-180fe45e/chess.js" */
/** @import {Clock} from "../kit/clock.js" */
import { KIB, secToMs } from "../../shared/units.js";
import { Chess, DEFAULT_POSITION } from "../../vendor/chessjs-180fe45e/chess.js";
import { fallen, give, halt, readClock, run, stopped } from "../kit/clock.js";

/** Half moves a game may have: it then stops without a result. */
export const LONGEST = 600;
/** Times a position stands on the board, and half moves without a capture or a pawn's move: a draw to claim, and one by itself. */
const REPEATS = { claim: 3, end: 5 };
const QUIET = { claim: 100, end: 150 };
/** The longest move is seven letters ("Qa1xb2+") and a space. */
const MOVES_MAX = LONGEST * 8;
/** The longest time of a side and the most added per move, in seconds. */
const MOST = { time: 36_000, add: 600 };
const SQUARES = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

/** @typedef {{time: number[] | null, add: number[]}} Setup seconds for White and Black, and added with each move; `time` null: no clock */
/** @typedef {{do: "move", move: string} | {do: "draw" | "resign" | "pause" | "go"}} Act `move`: "e2e4", "e7e8q" */
/**
 * What ended a game; "" while it runs. Time is not among them: it is over by the clock alone, which every page reads
 * for itself (result.js).
 * @typedef {"" | "mate" | "stalemate" | "material" | "fivefold" | "75" | "length" | "threefold" | "50" | "agreed" | "resigned"} End
 */
/** @typedef {{moves: string, end: End, clock: Clock | null, add: number[]}} State `moves` in chess notation, a space between */
/** @typedef {{game: Chess, moves: string, last: string, met: string[]}} Table a game set up; `last`: "e2e4", `met`: each position so far */

const list = (/** @type {string} */ moves) => (moves ? moves.split(" ") : []);
const uci = (/** @type {Move} */ m) => m.from + m.to + (m.promotion ?? "");
/**
 * What makes two positions the same: pieces, side to move, castling, en passant. chess.js names the en passant square
 * only when the capture is legal; its own count of repeats does not ask, and comes one late when that pawn is pinned.
 */
const place = (/** @type {string} */ fen) => fen.split(" ", 4).join(" ");

/** @returns {Table} */
const table = () => ({ game: new Chess(), moves: "", last: "", met: [place(DEFAULT_POSITION)] });

/** Plays one move on the table; null when it is not legal. @param {Table} t @param {string | {from: string, to: string, promotion?: string}} move */
function play(t, move) {
  /** @type {Move} */
  let done;
  try {
    done = t.game.move(move);
  } catch {
    return null;
  }
  t.moves = t.moves ? `${t.moves} ${done.san}` : done.san;
  t.last = uci(done);
  t.met.push(place(done.after));
  return done;
}

/** Half moves played. */
const count = (/** @type {Table} */ t) => t.met.length - 1;
const repeats = (/** @type {Table} */ t) => t.met.filter((p) => p === t.met.at(-1)).length;
const quiet = (/** @type {Table} */ t) => Number(t.game.fen().split(" ")[4]);

/** A draw that needs nobody's word, else "". @param {Table} t @returns {End} */
function drawn(t) {
  if (t.game.isInsufficientMaterial()) return "material";
  if (repeats(t) >= REPEATS.end) return "fivefold";
  if (quiet(t) >= QUIET.end) return "75";
  return count(t) >= LONGEST ? "length" : "";
}

/** How the board ends the game, else "": mate comes before any draw. @param {Table} t @returns {End} */
function ended(t) {
  if (t.game.moves().length === 0) return t.game.isCheck() ? "mate" : "stalemate";
  return drawn(t);
}

/** The draw the side to move may claim, else "". @param {Table} t @returns {End} */
const claim = (t) => (repeats(t) >= REPEATS.claim ? "threefold" : quiet(t) >= QUIET.claim ? "50" : "");

/**
 * The table last used, so that a tap plays one move and not the whole game again, on a phone too. It only saves time: a
 * table is known by its moves, and for others (another game, a step back) one is set up anew.
 */
let kept = table();

/** The table as these moves leave it; null when one is not legal, not written as chess.js writes it, or comes after the end. @param {string} moves */
function laid(moves) {
  if (kept.moves === moves) return kept;
  const t = table();
  for (const move of list(moves)) if (drawn(t) || play(t, move)?.san !== move) return null;
  kept = t;
  return t;
}

/** @param {unknown} list @param {number} least @param {number} most @returns {list is number[]} a whole number for each side */
const both = (list, least, most) =>
  Array.isArray(list) && list.length === 2 && list.every((n) => Number.isInteger(n) && n >= least && n <= most);

/** The state after a move, null when it is not legal. @param {State} state @param {string} move @param {Clock | null} lying the clock, stopped @param {number} now @returns {State | null} */
function moved(state, move, lying, now) {
  const t = laid(state.moves);
  if (!t) return null;
  const side = count(t) % 2;
  const [from, to, promotion] = [move.slice(0, 2), move.slice(2, 4), move[4]];
  // chess.js drops a promotion where there is none; here that is another move than the one asked for.
  if (!play(t, promotion ? { from, to, promotion } : { from, to }) || t.last !== move) return null;
  const end = ended(t);
  return {
    ...state,
    moves: t.moves,
    end,
    // A clock that stood, at the start or after a pause, runs from this move on.
    clock: lying && (end ? lying : run(give(lying, side, secToMs(state.add[side] ?? 0)), 1 - side, now)),
  };
}

/** @type {Rules<Setup, State, Act>} */
export default {
  id: "chess",
  version: 1,
  limits: { state: 6 * KIB, act: 100, undo: 20 },

  setup(raw) {
    const { time, add } = /** @type {Partial<Setup>} */ (raw ?? {});
    if (!both(add, 0, MOST.add) || !(time === null || both(time, 1, MOST.time))) return null;
    return { time: time && [...time], add: [...add] };
  },

  load(raw) {
    const { moves, end, clock, add } = /** @type {Partial<State>} */ (raw ?? {});
    if (typeof moves !== "string" || moves.length > MOVES_MAX || !both(add, 0, MOST.add)) return null;
    const t = laid(moves);
    if (!t) return null;
    const found = ended(t);
    const said = ["", "agreed", "resigned", claim(t)];
    if (typeof end !== "string" || !(found ? end === found : said.includes(end))) return null;
    const time = clock === null ? null : readClock(clock, 2);
    if (clock !== null && (!time || (time.on !== null && (end !== "" || time.on !== count(t) % 2)))) return null;
    return { moves, end, clock: time, add: [...add] };
  },

  act(raw) {
    const { do: what, move } = /** @type {{do?: unknown, move?: unknown}} */ (raw ?? {});
    if (what === "move") return typeof move === "string" && SQUARES.test(move) ? { do: what, move } : null;
    return what === "draw" || what === "resign" || what === "pause" || what === "go" ? { do: what } : null;
  },

  // Each side has its first seconds before move one, as the Laws have it: 3+2 starts at 3:02.
  start: ({ time, add }) => ({
    moves: "",
    end: "",
    clock: time && stopped(time.map((s, side) => secToMs(s + (add[side] ?? 0)))),
    add,
  }),

  apply(state, act, { now }) {
    const { clock, moves } = state;
    if (state.end || (clock && fallen(clock, now) !== null)) return null;
    const lying = clock && halt(clock, now);
    switch (act.do) {
      case "move":
        return moved(state, act.move, lying, now);
      case "pause":
        return lying === clock ? state : { ...state, clock: lying };
      case "go":
        return !clock || clock.on !== null ? state : { ...state, clock: run(clock, list(moves).length % 2, now) };
      case "resign":
        return { ...state, end: "resigned", clock: lying };
      default: {
        const t = laid(moves);
        return t && { ...state, end: claim(t) || "agreed", clock: lying };
      }
    }
  },

  save: (state, { now }) => ({ ...state, clock: state.clock && halt(state.clock, now) }),

  /** The moves to choose from and the notation go to the owner alone: the room would read a player's mind from them. */
  see({ moves, end, clock }, who) {
    const t = laid(moves);
    if (!t) return null;
    const mine = who.role === "owner";
    return {
      place: t.game.fen().split(" ", 1)[0] ?? "",
      last: t.last,
      count: count(t),
      said: list(moves).at(-1) ?? "",
      check: t.game.isCheck(),
      end,
      clock,
      claim: end ? "" : claim(t),
      legal: mine && !end ? t.game.moves({ verbose: true }).map(uci) : [],
      moves: mine ? moves : "",
    };
  },
};
