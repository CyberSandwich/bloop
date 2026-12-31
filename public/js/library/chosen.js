// Which rows a command, the pane and a chooser's Present mean: read from the store's state, changing nothing. Apart from
// state.js, since the list draws without it: no part of a page's first load imports it.
/** @import {State} from "./state.js" */
/** @import {Tree} from "./tree.js" */

import { closure } from "./places.js";
import { choosing } from "./state.js";
import { everyItem, orderOf, tickable } from "./tree.js";

/** The rows Select All takes: all in front, in a chooser those that can be presented. @param {State} s */
export const pickable = (s) => (choosing(s) ? orderOf(s).filter((id) => tickable(s.tree?.byId.get(id))) : orderOf(s));

/** What a chooser presents, in Trash too. @param {State} s */
export const ticksOf = (s) => s.kept?.sel ?? s.sel;

/** The same ticks changed, without a word to Trash, whose own selection stays. @param {State} s @param {ReadonlySet<string>} sel @returns {Partial<State>} */
export const withTicks = (s, sel) => (s.kept ? { kept: { ...s.kept, sel } } : { sel });

/** The ids the pane shows: the selection, or a chooser's previewed row alone. @param {State} s @returns {string[]} */
export const shownOf = (s) =>
  choosing(s) ? (s.peek && s.tree?.byId.get(s.peek)?.days === 0 ? [s.peek] : []) : [...s.sel];

/**
 * The ids a command acts on when it is pointed at none: the selection. A chooser's are its ticks while Select is on, a
 * ticked folder standing for all in it, else the row it previews. A session's list selects by ticks alone: else the row in focus.
 * @param {State} s @returns {string[]}
 */
export function chosen(s) {
  const at = (/** @type {string} */ id) => s.tree?.byId.get(id);
  if (s.show && !s.sel.size) return s.focus && at(s.focus) ? [s.focus] : [];
  if (!choosing(s)) return [...s.sel];
  const live = s.selmode ? [...s.sel].filter((id) => at(id)?.days === 0) : [];
  return live.length ? live.filter((id) => !s.sel.has(at(id)?.parent ?? "")) : shownOf(s);
}

/** The files among the ticks, in the library's order: what a chooser sends (a ticked folder stands for its files). @param {Tree} tree @param {ReadonlySet<string>} sel @returns {string[]} */
export const leaves = (tree, sel) =>
  everyItem(tree)
    .filter((i) => !i.isFolder && sel.has(i.id))
    .map((i) => i.id);

/**
 * The ticks after one row's tick is flipped: a folder takes everything inside it along, and taking a tick away takes it
 * from every folder above too, so a ticked folder always means all of it.
 * @param {Tree} tree @param {ReadonlySet<string>} sel @param {string} id @returns {Set<string>}
 */
export function ticked(tree, sel, id) {
  const next = new Set(sel);
  const on = !sel.has(id);
  for (const k of closure(tree, id)) {
    if (on) next.add(k);
    else next.delete(k);
  }
  if (!on) for (let up = tree.byId.get(id)?.parent; up; up = tree.byId.get(up)?.parent) next.delete(up);
  return next;
}
