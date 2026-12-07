// The columns a list shows, as the account saves them: the header's drag and the columns menu both edit this one list
// (`cols` in the account's preferences). Pure. Recents shows Last Used in Modified's place, so every edit names the
// column by its saved name (`savedName`), and a list never holds both.
import { colsOf } from "./columns.js";

/** Every column the account can show, in the order the columns menu lists them: the saved names (shared/prefs.js). */
export const COLUMN_CHOICES = ["mod", "created", "presented", "size", "kind", "slides"];

/** @param {string} column */
export const savedName = (column) => (column === "used" ? "mod" : column);

/** The columns a drag or Move can place: Trash's are fixed. @param {string} view @param {string[]} saved */
export const movable = (view, saved) => (view === "trash" ? [] : colsOf(view, saved));

/** The saved list once the shown columns are in `shown`'s order: each takes the next place a shown one held. @param {string[]} saved @param {string[]} shown */
export function placed(saved, shown) {
  const names = shown.map(savedName);
  const next = [...names];
  return saved.map((c) => (names.includes(c) ? (next.shift() ?? c) : c));
}

/** The saved list with `column` shown (at the end) or hidden. @param {string[]} saved @param {string} column */
export const toggled = (saved, column) =>
  saved.includes(column) ? saved.filter((c) => c !== column) : [...saved, column];

/** The saved list with `column` shown in `at`'s place. @param {string[]} saved @param {string} at @param {string} column */
export const swapped = (saved, at, column) => saved.map((c) => (c === at ? column : c));

/** The shown columns with `column` moved `by` places. @param {string[]} shown @param {string} column @param {number} by */
export function moved(shown, column, by) {
  const next = [...shown];
  const i = next.indexOf(column);
  if (i >= 0) next.splice(i + by, 0, ...next.splice(i, 1));
  return next;
}
