// The gallery's chess states (fixtures-modules.js takes them in): a setup and the moves that led there.

export const FAST = { time: [180, 180], add: [2, 2] };
const NO_CLOCK = { time: null, add: [0, 0] };

/** Moves by their squares, the first `ago` ms back and one every `each`. @param {string} moves @param {number} [ago] @param {number} [each] @returns {[number, object][]} */
export const played = (moves, ago = 60_000, each = 4000) =>
  moves.split(" ").map((move, i) => [ago - i * each, { do: "move", move }]);

const OPENING = "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5c6 d7c6 e1g1";
const KNIGHTS = "g1f3 g8f6 f3g1 f6g8";

/**
 * @param {string} id @param {string} title @param {"mstage" | "mremote"} surface
 * @param {object} setup @param {[number, object][]} [acts] @param {boolean} [plain] the slow PC's solid ground
 */
const state = (id, title, surface, setup, acts = [], plain = false) => ({
  id,
  title,
  group: "Modules",
  surface,
  search: "",
  module: "chess",
  setup,
  acts,
  plain,
});

export const CHESS_STATES = [
  state("m-chess", "Chess 3+2, before move one", "mstage", FAST),
  state("m-chess-run", "Chess, a game on", "mstage", FAST, played(OPENING)),
  state("m-chess-plain", "Chess, slow PC", "mstage", FAST, played(OPENING), true),
  state("m-chess-check", "Chess, check, no clock", "mstage", NO_CLOCK, played("e2e4 f7f6 d1h5")),
  state("m-chess-mate", "Chess, mate", "mstage", FAST, played("f2f3 e7e5 g2g4 d8h4")),
  state("m-chess-time", "Chess, time over", "mstage", { time: [30, 30], add: [0, 0] }, played("e2e4", 40_000)),
  state("m-chess-long", "Chess, ten hours a side", "mstage", { time: [36_000, 36_000], add: [0, 0] }),
  { ...state("m-chess-join", "Chess, the code to join", "mstage", FAST), join: true },
  state("m-chess-remote", "Phone: chess", "mremote", FAST, played(OPENING)),
  state("m-chess-remote-new", "Phone: chess, before move one", "mremote", NO_CLOCK),
  state("m-chess-remote-claim", "Phone: chess, a draw to claim", "mremote", FAST, played(`${KNIGHTS} ${KNIGHTS}`)),
  state("m-chess-remote-over", "Phone: chess, mate", "mremote", NO_CLOCK, played("f2f3 e7e5 g2g4 d8h4")),
];
