// The Change End Time question's time rules and words (core/length.js).
import { MIN_LENGTH_SECONDS } from "../shared/length.js";
import { HOUR_MS } from "../shared/units.js";

/**
 * Whole seconds from `now` to the next `HH:MM:00` on this phone's clock: today while it is still ahead, otherwise
 * tomorrow (a time just past is about a day away, never shortened to the minimum). In the hour a clock change
 * repeats, a time whose first pass has gone is still ahead at its second.
 * @param {string} value an `<input type="time">` value
 * @param {Date} [now]
 */
export function secondsUntil(value, now = new Date()) {
  const [h = 0, m = 0] = value.split(":").map(Number);
  const target = new Date(now);
  target.setHours(h, m, 0, 0);
  if (target.getTime() <= now.getTime()) {
    const again = new Date(target.getTime() + HOUR_MS);
    if (again.getTime() > now.getTime() && again.getHours() === h && again.getMinutes() === m)
      target.setTime(again.getTime());
    else target.setDate(target.getDate() + 1);
  }
  return Math.floor((target.getTime() - now.getTime()) / 1000);
}

/**
 * Whether a typed time may be set: its next occurrence is at least the minimum away and within `roomSeconds`, what the
 * server leaves (it stops at approval plus the cap). Nothing is clamped, so a time just past (a day away) is refused.
 * @param {string} value @param {number} roomSeconds @param {Date} [now]
 */
export function canSet(value, roomSeconds, now = new Date()) {
  if (!value) return false;
  const seconds = secondsUntil(value, now);
  return seconds >= MIN_LENGTH_SECONDS && seconds <= roomSeconds;
}

/**
 * Why a typed time cannot be set, empty where it can.
 * @param {string} value @param {number} room seconds the end may still move @param {string} latest the latest end, on the phone's clock
 */
export function whyNot(value, room, latest) {
  if (canSet(value, room)) return "";
  if (!value) return "Pick a time";
  return secondsUntil(value) < MIN_LENGTH_SECONDS
    ? "Pick a time at least 1 minute ahead"
    : `Pick a time before ${latest}`;
}

/** "45 minutes", "1 hour", "1 hour 20 minutes". @param {number} seconds */
export function inWords(seconds) {
  const all = Math.max(1, Math.ceil(seconds / 60));
  const said = (/** @type {number} */ n, /** @type {string} */ unit) =>
    n ? [`${n} ${unit}${n === 1 ? "" : "s"}`] : [];
  return [...said(Math.floor(all / 60), "hour"), ...said(all % 60, "minute")].join(" ");
}
