// The gallery's module states, shown by module.html: a setup and the acts that led there, each `[ms ago, act]`. The
// rules work out the rest, so a state is never a shape the module could not be in. An act `{tally}` is no act but the
// count of what an audience answered. fixtures.js registers them.
/** @import {AnyRules} from "../js/modules/contract.js" */
import { act, begin, counted } from "../js/modules/game.js";

/**
 * The game a state shows at `now`: begun from its setup and its acts played, each by the owner unless it names a player's
 * seat, since game.js takes none from the Screen. null: the setup or an act was refused, and the state would not show
 * what it says.
 * @param {AnyRules} rules @param {{setup: unknown, acts: [ago: number, raw: unknown, seat?: number][]}} state @param {number} now
 */
export function played(rules, { setup, acts }, now) {
  const env = (/** @type {number} */ ago, /** @type {number | undefined} */ seat = undefined) => {
    const role = seat === undefined ? /** @type {const} */ ("owner") : /** @type {const} */ ("player");
    return { now: now - ago, rand: 0, who: { role, seat: seat ?? 0 }, text: true };
  };
  let game = begin(rules, { setup, saved: null }, env(0));
  for (const [ago, raw, seat] of acts) {
    const { tally } = /** @type {{tally?: object}} */ (raw);
    const { round = "" } = (tally && game && rules.collect?.(game.state)) || {};
    if (!game) return null;
    const count = /** @type {import("../js/modules/contract.js").Tally} */ ({ round, ...tally });
    game = tally ? counted(rules, game, count) : act(rules, game, raw, env(ago, seat));
  }
  return game;
}

import { CHESS_STATES } from "./fixtures-chess.js";
import { POLL_STATES } from "./fixtures-poll.js";
import { WHEEL_STATES } from "./fixtures-wheel.js";

const chess = (/** @type {number} */ time, /** @type {number} */ add) => ({
  face: "chess",
  time: [time, time],
  add: [add, add],
});
const START = { do: "start" };
/** @type {[number, object][]} White moved twice, Black once; White's clock runs. */
const PLAYED = [
  [47_000, START],
  [33_000, { do: "press", side: 0 }],
  [12_000, { do: "press", side: 1 }],
];
const LONG = ["Faculty of Economics", "Wirtschaftsingenieure", "Red", "Blue", "Green", "Yellow", "Purple", "Orange"];
const teams = (/** @type {number} */ n, /** @type {number[]} */ steps = [1]) => ({
  teams: LONG.slice(0, n),
  steps,
});
/** @param {number} n */
const points = (n) =>
  Array.from({ length: n }, (_, team) =>
    Array.from({ length: team % 3 }, () => /** @type {[number, object]} */ ([0, { do: "add", team, by: 1 }])),
  ).flat();

/**
 * @param {string} id @param {string} title @param {"mstage" | "mremote"} surface @param {string} module
 * @param {object} setup @param {[number, object][]} [acts] @param {boolean} [plain] the slow PC's solid ground
 */
const state = (id, title, surface, module, setup, acts = [], plain = false) => ({
  id,
  title,
  group: "Modules",
  surface,
  search: "",
  module,
  setup,
  acts,
  plain,
});

export const MODULE_STATES = [
  state("m-clock-chess", "Chess clock 3+2, before move one", "mstage", "clock", chess(180, 2)),
  state("m-clock-chess-run", "Chess clock, running", "mstage", "clock", chess(180, 2), PLAYED),
  state("m-clock-chess-plain", "Chess clock, slow PC", "mstage", "clock", chess(180, 2), PLAYED, true),
  state("m-clock-chess-over", "Chess clock, time over", "mstage", "clock", chess(30, 0), [[40_000, START]]),
  state("m-clock-chess-long", "Chess clock, ten hours a side", "mstage", "clock", chess(36_000, 600)),
  state("m-clock-timer", "Timer", "mstage", "clock", { face: "timer", time: [300] }, [[61_500, START]]),
  state("m-clock-timer-over", "Timer past its time", "mstage", "clock", { face: "timer", time: [60] }, [
    [3_700_000, START],
  ]),
  state("m-clock-stopwatch", "Stopwatch", "mstage", "clock", { face: "stopwatch" }, [[3_725_000, START]]),
  state("m-clock-stopwatch-plain", "Stopwatch, slow PC", "mstage", "clock", { face: "stopwatch" }, [], true),
  state("m-clock-remote-chess", "Phone: chess clock", "mremote", "clock", chess(180, 2), PLAYED),
  state("m-clock-remote-ready", "Phone: chess clock not started", "mremote", "clock", chess(900, 10)),
  state("m-clock-remote-32", "Phone: chess clock 3+2 to try", "mremote", "clock", chess(180, 2)),
  state("m-clock-remote-over", "Phone: time over", "mremote", "clock", chess(30, 0), [[40_000, START]]),
  state("m-clock-remote-timer", "Phone: timer", "mremote", "clock", { face: "timer", time: [300] }),
  state("m-clock-remote-stopwatch", "Phone: stopwatch", "mremote", "clock", { face: "stopwatch" }, [], true),
  state("m-score-2", "Scoreboard, two teams", "mstage", "scoreboard", teams(2), points(2)),
  state("m-score-2-plain", "Scoreboard, slow PC", "mstage", "scoreboard", teams(2), points(2), true),
  state("m-score-3", "Scoreboard, three teams", "mstage", "scoreboard", teams(3), points(3)),
  state("m-score-4", "Scoreboard, four teams", "mstage", "scoreboard", teams(4), points(4)),
  state("m-score-8", "Scoreboard, eight teams", "mstage", "scoreboard", teams(8), points(8)),
  state("m-score-remote", "Phone: scoreboard", "mremote", "scoreboard", teams(2, [1, 2, 3]), points(2)),
  state("m-score-remote-8", "Phone: eight teams, slow PC", "mremote", "scoreboard", teams(8), points(8), true),
  ...CHESS_STATES,
  ...POLL_STATES,
  ...WHEEL_STATES,
];
