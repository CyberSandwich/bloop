// A moment in a list, in the caller's words.
import { F } from "../core/copy-library.js";
import { dateLabel } from "../shared/date.js";
import { DAY_MS } from "../shared/units.js";

/** Local midnight at or before `ms`: the day a person living there would say it was. @param {number} ms */
export const localDayStart = (ms) => new Date(ms).setHours(0, 0, 0, 0);

/**
 * "Today, 9:05 AM" and "Yesterday, ..." through the caller's words (copy owns them), else the dated day with its year.
 * Days count from local midnight of `now`; a moment ahead of `now` reads as today.
 * @param {number} ms @param {number} now
 * @param {{today: (clock: string) => string, yesterday: (clock: string) => string}} words
 */
export function whenLabel(ms, now, words) {
  const days = Math.round((localDayStart(now) - localDayStart(ms)) / DAY_MS);
  if (days > 1) return dateLabel(ms, { year: true });
  const clock = new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return (days === 1 ? words.yesterday : words.today)(clock);
}

/** What a list's date column shows for a moment: its label, or "Never" for none. @param {number} ms @param {number} now */
export const whenOf = (ms, now) => (ms ? whenLabel(ms, now, F.when) : F.never);
