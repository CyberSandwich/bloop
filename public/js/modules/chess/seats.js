// Chess with two players, each on a phone of their own: the rules of rules.js, and what a seat may do. Seat 0 is White, 1
// Black. For the Worker alone (../rules.js): a page without a session has only its owner, and never loads this.
// The owner is asked nothing here: every act of theirs is judged by rules.js as before, and is the last word.
/** @import {Rules, Who} from "../contract.js" */
/** @import {Act, Setup, State} from "./rules.js" */
import chess from "./rules.js";

/**
 * `offer`: the side that offers a draw, for as long as the other has not answered. Only a game that runs has one: Save and
 * Undo leave it out. An older build that wakes such a game drops it and plays on, so it is no new version.
 * @typedef {State & {offer?: number}} Seated
 */

/** @type {Who} */
const OWNER = { role: "owner", seat: 0 };

/** The side to move. @param {State} state */
const turnOf = ({ moves }) => (moves ? moves.split(" ").length % 2 : 0);

/** The owner stopped the clock, or stepped back: the players wait until the owner lets it go on. @param {State} state */
const waits = ({ clock, moves }) => clock?.on === null && moves !== "";

/** @param {Seated} seated @returns {State} */
const bare = ({ offer: _, ...state }) => state;

/**
 * `at`: the board a player made it on, as `see` showed it (`place`). `empty`: a player was put out, so the clock stops and
 * what they offered is offered no more.
 * @typedef {(Act | {do: "empty"}) & {at?: string}} Placed
 */

/** What differs from rules.js; ../rules.js puts the two together. @type {Omit<Rules<Setup, Seated, Placed>, "id" | "version" | "setup" | "start">} */
export default {
  seats: { max: 2, role: "player" },
  limits: { ...chess.limits, act: 160 },

  act(raw) {
    const { do: what, at } = /** @type {{do?: unknown, at?: unknown}} */ (raw ?? {});
    if (what === "empty") return { do: what };
    const act = chess.act(raw);
    return act && typeof at === "string" ? { ...act, at } : act;
  },

  load(raw, from) {
    const state = chess.load(raw, from);
    const { offer } = /** @type {Partial<Seated>} */ (raw ?? {});
    return state && !state.end && (offer === 0 || offer === 1) ? { ...state, offer } : state;
  },

  apply(seated, act, env) {
    const { offer } = seated;
    const state = bare(seated);
    // Time runs from White's first move on, whoever says go.
    if (act.do === "go" && !state.moves) return seated;
    const { role, seat } = env.who;
    const turn = turnOf(state);
    if (act.do === "empty") return role === "owner" ? chess.apply(state, { do: "pause" }, env) : null;
    if (role !== "owner") {
      if (act.do === "pause" || act.do === "go") return null;
      const now = /** @type {{place: string, claim: string} | null} */ (chess.see?.(state, OWNER));
      // Made before the owner reset or stepped back, or before the other's move was seen: not what the player meant.
      if (act.at !== now?.place) return null;
      if (act.do === "draw") {
        // Only the other's offer, or the rules, end the game; a word alone waits for its answer.
        if (offer !== 1 - seat && !(seat === turn && now?.claim)) {
          const runs = chess.apply(state, { do: "pause" }, env) !== null;
          return runs ? { ...seated, offer: seat } : null;
        }
      } else if (seat !== turn || (act.do === "move" && waits(state))) return null;
    }
    const next = chess.apply(state, act, env);
    if (next === state) return seated;
    // The other side's move is a no.
    const stands = next && !next.end && offer !== undefined && !(act.do === "move" && turn !== offer);
    return stands ? { ...next, offer } : next;
  },

  save: (seated, env) => chess.save?.(bare(seated), env),

  /** A player is shown the moves of their own side in their own turn, and never the game's notation. */
  see(seated, who) {
    const state = bare(seated);
    if (who.role !== "player") return chess.see?.(state, who);
    const mine = who.seat === turnOf(state) && !waits(state);
    const seen = /** @type {object | null} */ (chess.see?.(state, mine ? OWNER : who));
    return seen && { ...seen, moves: "", offer: seated.offer ?? null };
  },
};
