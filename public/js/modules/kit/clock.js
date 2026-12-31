// The one clock: counters of which at most one runs. A timer has one, a chess clock two; a stopwatch is a counter that
// starts at 0 and is read below it. A clock is a stored moment, never a count of ticks: every page and the server read
// the same time from it, and nothing runs while it runs. Times in ms; `now` is always the server's.
import { clock as digits } from "../../shared/duration.js";

/** @typedef {{left: number[], on: number | null, since: number}} Clock what each side had left at `since`, and whose runs */

/** @param {number[]} left @returns {Clock} */
export const stopped = (left) => ({ left, on: null, since: 0 });

/** What `side` has left; below 0 once its time is over. @param {Clock} c @param {number} side @param {number} now */
export const leftOf = (c, side, now) => (c.left[side] ?? 0) - (c.on === side ? Math.max(0, now - c.since) : 0);

/** The clock stopped at `now`. @param {Clock} c @param {number} now @returns {Clock} */
export const halt = (c, now) => (c.on === null ? c : stopped(c.left.map((_, side) => leftOf(c, side, now))));

/** `side` runs from `now`, any other stops. @param {Clock} c @param {number} side @param {number} now @returns {Clock} */
export const run = (c, side, now) => (c.on === side ? c : { left: halt(c, now).left, on: side, since: now });

/** `ms` more for `side` (less, below 0), running or not. @param {Clock} c @param {number} side @param {number} ms @returns {Clock} */
export const give = (c, side, ms) => ({ ...c, left: c.left.map((left, i) => (i === side ? left + ms : left)) });

/** The side whose time is over, else null. Only the running side's falls, so there is one at most. @param {Clock} c @param {number} now */
export const fallen = (c, now) => {
  const side = c.left.findIndex((_, i) => leftOf(c, i, now) <= 0);
  return side < 0 ? null : side;
};

/**
 * `side` ends its move: it gets `add` more, and the next side runs. null when it is not running or its time is over.
 * @param {Clock} c @param {number} side @param {number} add @param {number} now @returns {Clock | null}
 */
export const press = (c, side, add, now) =>
  c.on !== side || fallen(c, now) !== null ? null : run(give(c, side, add), (side + 1) % c.left.length, now);

/** A clock off the wire or out of storage, `sides` long; null for anything else. @param {unknown} raw @param {number} sides @returns {Clock | null} */
export function readClock(raw, sides) {
  const { left, on, since } = /** @type {Partial<Clock>} */ (raw ?? {});
  if (!Array.isArray(left) || left.length !== sides || !left.every(Number.isFinite)) return null;
  if (on !== null && !(Number.isInteger(on) && Number(on) >= 0 && Number(on) < sides)) return null;
  return Number.isFinite(since)
    ? { left: [...left], on: /** @type {number | null} */ (on), since: Number(since) }
    : null;
}

/** Below this, tenths show. */
const TENTHS_MS = 10_000;
/** "3:02", "0:09.4" in the last ten seconds, and past 0 the time since: it reads 0 only once the time is over. @param {number} left */
export function reading(left) {
  if (left <= 0) return digits(-left / 1000);
  if (left > TENTHS_MS - 100) return digits(Math.ceil(left / 1000));
  const tenths = Math.ceil(left / 100);
  return `${digits(tenths / 10)}.${tenths % 10}`;
}
