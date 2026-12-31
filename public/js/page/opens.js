// How often a page was opened: a number, never who.
import { row } from "../auth/cards.js";
import { PAGE as T } from "../core/copy-page.js";
import { CHROME_ICONS } from "../library/chrome-icons.js";

/** @param {(number | null)[]} days a day that was not counted is null */
export function opensPart(days) {
  const mark = CHROME_ICONS.eye;
  if (days.every((n) => n === null)) return [row({ mark, name: T.opensNone, line: T.opensNoneLine })];
  const total = days.reduce((/** @type {number} */ sum, n) => sum + (n ?? 0), 0);
  return [row({ mark, name: T.opens(total), line: T.opensLine(days.length) })];
}
