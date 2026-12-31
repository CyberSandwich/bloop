// The chess board, 64 buttons: it draws the position it is handed, reports a move, stops, and knows no rules. Nothing
// else reaches into it, so another board can take its place behind the same three calls.
import { glide, timing } from "../../core/motion.js";
import { el } from "../../core/ui.js";
import { button } from "../kit/parts.js";
import { drag } from "./drag.js";

/**
 * @typedef {object} Position
 * @property {string} place the board part of a FEN: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR"
 * @property {string[]} legal the moves this person may make now: "e2e4", "e7e8q"; empty: only look
 * @property {string} last the last move: "e2e4", or ""
 * @property {"" | "K" | "k"} check the king in check, as `place` writes it
 * @property {boolean} turned Black at the bottom
 */

/** @type {Record<string, string>} */
const NAMES = { k: "King", q: "Queen", r: "Rook", b: "Bishop", n: "Knight", p: "Pawn" };
const isBlack = (/** @type {string} */ p) => p === p.toLowerCase();
/** The class of a piece's picture: "wk", "bp". */
const kindOf = (/** @type {string} */ p) => (isBlack(p) ? "b" : "w") + p.toLowerCase();
const nameOf = (/** @type {string} */ p) => `${isBlack(p) ? "Black" : "White"} ${NAMES[p.toLowerCase()]}`;

/** @param {string} place @returns {string[]} 64 letters from a8 to h1, "" for an empty square */
const cells = (place) =>
  [...place.replaceAll("/", "").replace(/\d/g, (n) => " ".repeat(Number(n)))].map((c) => c.trim());

/**
 * @param {HTMLElement} host
 * @param {{move: (uci: string) => void, still: () => boolean}} io
 * @returns {{draw: (next: Position) => void, stop: () => void}}
 */
export function board(host, io) {
  /** Square name to its button, from a8 to h1. @type {Map<string, HTMLButtonElement>} */
  const squares = new Map();
  /** @type {Position} */
  let seen = { place: "", legal: [], last: "", check: "", turned: false };
  let from = "";
  /** The last move was dragged there: it does not glide as well. */
  let dropped = false;

  const may = (/** @type {string} */ start) => seen.legal.some((m) => m.startsWith(start));

  const pick = (/** @type {string} */ at) => {
    from = at && may(at) ? at : "";
    ask.hidden = true;
    for (const [name, square] of squares) {
      square.classList.toggle("from", name === from);
      square.classList.toggle("to", from !== "" && may(from + name));
    }
  };

  /** The move leaves; its squares stay marked until the answer is drawn, which may take a while on a slow line. @param {string} move */
  const send = (move) => {
    pick("");
    for (const at of [move.slice(0, 2), move.slice(2, 4)]) squares.get(at)?.classList.add("sent");
    io.move(move);
  };

  /** Four pieces over the board to choose from. @param {string[]} moves the same move with each piece */
  const promote = (moves) => {
    const side = moves[0]?.[3] === "8" ? "w" : "b";
    ask.replaceChildren(
      ...["q", "r", "b", "n"].map((kind) => {
        const choice = button(NAMES[kind] ?? "", () => send(moves.find((m) => m[4] === kind) ?? ""), { bare: true });
        choice.className = "sq";
        choice.append(el("i", { class: side + kind }));
        return choice;
      }),
    );
    ask.hidden = false;
  };

  /** A square was chosen: the move there, or its piece taken up. @param {string} at */
  const go = (at) => {
    const moves = from ? seen.legal.filter((m) => m.startsWith(from + at)) : [];
    if (moves.length > 1) promote(moves);
    else if (moves[0]) send(moves[0]);
    else pick(at === from ? "" : at);
  };

  const ask = el("div", { class: "ask", hidden: "" });
  // Beside the four pieces: no promotion after all.
  ask.addEventListener("click", (e) => {
    if (e.target === ask) pick("");
  });
  const root = el("div", { class: "chess-board" });
  const dragged = drag(
    root,
    (at) => {
      pick(at);
      return from !== "";
    },
    (at) => {
      dropped = at !== "" && from !== "" && may(from + at);
      if (dropped) go(at);
      else pick("");
    },
  );
  for (let i = 0; i < 64; i++) {
    const at = `${"abcdefgh"[i % 8]}${8 - (i >> 3)}`;
    const square = button(at, () => dragged() || go(at), { bare: true });
    square.className = (i + (i >> 3)) % 2 ? "sq dark" : "sq";
    Object.assign(square.dataset, { at, col: at[0], row: at[1] });
    square.append(el("i", { class: "" }));
    squares.set(at, square);
  }
  host.append(root);

  /** The piece that just moved glides in from where it stood. @param {string} move */
  const slide = (move) => {
    const [a, b] = [squares.get(move.slice(0, 2)), squares.get(move.slice(2, 4))];
    const piece = b?.firstElementChild;
    if (a && b && piece instanceof HTMLElement)
      glide(piece, a.getBoundingClientRect(), b.getBoundingClientRect(), false, timing("--dur-out", "--ease-out"));
  };

  return {
    draw(next) {
      const fresh = next.last !== seen.last || next.place !== seen.place;
      const laid = next.turned === seen.turned && root.childElementCount > 0;
      seen = next;
      if (!laid) {
        const all = [...squares.values()];
        root.replaceChildren(...(seen.turned ? all.reverse() : all), ask);
      }
      const now = cells(seen.place);
      const looks = seen.legal.length === 0;
      root.classList.toggle("looks", looks);
      let i = 0;
      for (const [at, square] of squares) {
        const p = now[i++] ?? "";
        const piece = /** @type {Element} */ (square.firstElementChild);
        const kind = p && kindOf(p);
        // Left alone when it stays: a piece in the hand keeps its mark.
        if (piece.className.split(" ")[0] !== kind) piece.className = kind;
        square.ariaLabel = p ? `${at}, ${nameOf(p)}` : at;
        square.tabIndex = looks ? -1 : 0;
        square.classList.toggle("full", p !== "");
        square.classList.toggle("last", at === seen.last.slice(0, 2) || at === seen.last.slice(2, 4));
        square.classList.toggle("check", p !== "" && p === seen.check);
        square.classList.remove("sent");
      }
      const glides = fresh && laid && seen.last !== "" && !dropped && !io.still();
      dropped = false;
      // The same position again, a poll's or a refused move's: a piece already taken up stays so.
      if (!fresh && from !== "" && may(from)) return;
      pick("");
      if (glides) slide(seen.last);
    },
    stop: () => root.remove(),
  };
}
