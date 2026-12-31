// The clock's rules, one module with three faces: a chess clock, a timer and a stopwatch. All on kit/clock.js.
/** @import {Rules} from "../contract.js" */
/** @import {Clock} from "../kit/clock.js" */
import { MINUTE_MS } from "../../shared/units.js";
import { fallen, give, halt, leftOf, press, readClock, run, stopped } from "../kit/clock.js";

/**
 * @typedef {"chess" | "timer" | "stopwatch"} Face
 * @typedef {{face: Face, time?: number[], add?: number[]}} Setup seconds; `time` per side, `add` per side (chess alone)
 * @typedef {{face: Face, clock: Clock, turn: number, add: number[]}} State `turn`: whose side Start runs; `add` in ms
 * @typedef {{do: "start" | "pause" | "other"} | {do: "press" | "more", side: number} | {do: "set", time: number[], add?: number[]}} Act
 */

/** The longest time of a side and the most added per move, in seconds. */
export const MOST = { time: 36_000, add: 600 };
const SIDES = { chess: 2, timer: 1, stopwatch: 1 };

/** @param {unknown} list @param {number} length @param {number} least @param {number} most @returns {list is number[]} */
const whole = (list, length, least, most) =>
  Array.isArray(list) && list.length === length && list.every((n) => Number.isInteger(n) && n >= least && n <= most);

/** @param {unknown} face @returns {face is Face} */
const isFace = (face) => face === "chess" || face === "timer" || face === "stopwatch";

/** @param {unknown} raw @returns {Setup | null} */
function setup(raw) {
  const { face, time, add } = /** @type {Record<string, unknown>} */ (raw ?? {});
  if (!isFace(face)) return null;
  if (face === "stopwatch") return { face };
  if (!whole(time, SIDES[face], 1, MOST.time)) return null;
  if (face === "timer") return { face, time: [...time] };
  return whole(add, SIDES.chess, 0, MOST.add) ? { face, time: [...time], add: [...add] } : null;
}

/** A chess clock has the seconds added before move one too: 3+2 starts at 3:02. @param {Setup} s @returns {State} */
function start({ face, time = [0], add = [] }) {
  const sides = SIDES[face];
  const ms = Array.from({ length: sides }, (_, side) => (add[side] ?? 0) * 1000);
  const left = ms.map((extra, side) => (face === "stopwatch" ? 0 : (time[side] ?? 0) * 1000 + extra));
  return { face, clock: stopped(left), turn: 0, add: ms };
}

/** The side whose time is over, else null; a stopwatch has no time to be over. @param {State} s @param {number} now */
export const over = (s, now) => (s.face === "stopwatch" ? null : fallen(s.clock, now));

/** @type {Rules<Setup, State, Act>} */
export default {
  id: "clock",
  version: 1,
  limits: { state: 300, act: 120, undo: 0 },
  setup,
  load(raw) {
    const { face, clock, turn, add } = /** @type {Record<string, unknown>} */ (raw ?? {});
    if (!isFace(face)) return null;
    const sides = SIDES[face];
    const read = readClock(clock, sides);
    if (!read || !whole(add, sides, 0, MOST.add * 1000)) return null;
    if (!Number.isInteger(turn) || Number(turn) < 0 || Number(turn) >= sides) return null;
    return { face, clock: read, turn: Number(turn), add: [...add] };
  },
  act(raw) {
    const { do: what, side, time, add } = /** @type {Record<string, unknown>} */ (raw ?? {});
    if (what === "start" || what === "pause" || what === "other") return { do: what };
    if (what === "press" || what === "more") return side === 0 || side === 1 ? { do: what, side } : null;
    if (what !== "set" || !Array.isArray(time) || time.length < 1 || time.length > 2) return null;
    if (!whole(time, time.length, 1, MOST.time)) return null;
    if (add === undefined) return { do: what, time: [...time] };
    return whole(add, time.length, 0, MOST.add) ? { do: what, time: [...time], add: [...add] } : null;
  },
  start,
  apply(s, a, { now }) {
    const { clock, turn, face } = s;
    const flag = over(s, now);
    switch (a.do) {
      case "start":
        if (clock.on !== null) return s;
        return flag === null ? { ...s, clock: run(clock, turn, now) } : null;
      case "pause":
        return clock.on === null ? s : { ...s, clock: halt(clock, now) };
      case "press": {
        const next = face === "chess" ? press(clock, a.side, s.add[a.side] ?? 0, now) : null;
        return next && { ...s, clock: next, turn: /** @type {number} */ (next.on) };
      }
      // From 0 up, never from below: a minute more after the time is over is a whole minute.
      case "more": {
        if (face === "stopwatch" || a.side >= clock.left.length) return null;
        return { ...s, clock: give(clock, a.side, MINUTE_MS - Math.min(0, leftOf(clock, a.side, now))) };
      }
      case "other": {
        if (face !== "chess" || flag !== null) return null;
        const other = 1 - turn;
        return { ...s, clock: clock.on === null ? clock : run(clock, other, now), turn: other };
      }
      // Own times: a fresh clock of the same face. Reset goes back to the file's own.
      case "set": {
        if (clock.on !== null || face === "stopwatch") return null;
        const read = setup({ face, time: a.time, add: a.add });
        return read && start(read);
      }
      default:
        return null;
    }
  },
  save: (s, { now }) => ({ ...s, clock: halt(s.clock, now) }),
};
