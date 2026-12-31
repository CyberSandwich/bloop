// How rows are picked, in one of two ways: the Library's, a selection that a click replaces and a write lets go, here; and
// that of a page where files are chosen to be presented, whose ticks are what Present shows (present-picks.js, which that
// page alone loads and puts in). Trash selects as the Library does, on either page.
/** @import {State} from "./state.js" */
import { range } from "./range.js";
import { behind, choosing, store } from "./state.js";
import { orderOf } from "./tree.js";

/**
 * @typedef {{select: (ids: string[], anchor: string | null, multi: boolean) => void, flip: (id: string) => void,
 *   extend: (id: string) => void, band: (base: readonly string[], ids: string[]) => void,
 *   land: (s: State, ids: string[], presents: boolean) => Partial<State>, move: (s: State, to: {view: State["view"]}) => Partial<State>,
 *   keyed?: (s: State, command: string) => string | undefined}} Way
 *   `flip`: one row's tick; `extend`: every row from the anchor to this one; `band`: those a marquee covers, over what it
 *   began with; `land`: what a write made or brought in; `move`: what another view leaves; `keyed`: the row a key means,
 *   where that is not the selection
 */

/** Adds or takes away one row, leaving the rest: a tick, or a Cmd or Ctrl click. @param {string} id @param {ReadonlySet<string>} [base] */
export function toggle(id, base = store.get().sel) {
  const sel = new Set(base);
  if (!sel.delete(id)) sel.add(id);
  store.set({ sel, multi: true, anchor: id, focus: id });
}

/** @type {Way} */
const library = {
  select(ids, anchor, multi) {
    const s = store.get();
    store.set({ sel: new Set(ids), multi, anchor: anchor ?? s.anchor, focus: ids.at(-1) ?? s.focus });
  },
  flip: (id) => toggle(id),
  // The anchor stays, so the next one reaches from the same place.
  extend(id) {
    const s = store.get();
    store.set({ sel: new Set(range(orderOf(s), s.anchor, id)), multi: true, focus: id });
  },
  band: (base, ids) => store.set({ sel: new Set([...base, ...ids]), multi: true }),
  land: (_s, ids) => ({ sel: new Set(ids), multi: false, anchor: ids[0] ?? null, focus: ids[0] ?? null }),
  // Select mode carries its ticks from folder to folder, never into another view.
  move: (s, to) =>
    s.selmode && s.view === "files" && to.view === "files" ? {} : { sel: new Set(), anchor: null, multi: false },
};

let present = library;
/** @param {Way} way */
export const presentBy = (way) => {
  present = way;
};
const way = () => (choosing(store.get()) ? present : library);

/** Picks `ids` as a click does: selected, or where files are chosen, looked at. @param {string[]} ids @param {string | null} [anchor] @param {boolean} [multi] */
export const select = (ids, anchor = ids.at(-1) ?? null, multi = ids.length > 1) => way().select(ids, anchor, multi);
export const flip = (/** @type {string} */ id) => way().flip(id);
export const extendTo = (/** @type {string} */ id) => way().extend(id);
/** @param {readonly string[]} base @param {string[]} ids */
export const band = (base, ids) => way().band(base, ids);
/** @param {State} s @param {string} command */
export const keyedRow = (s, command) => (choosing(s) ? present.keyed?.(s, command) : undefined);
/** What a write made or brought in, picked where it landed in the library, whatever list is in front; `presents`: it can be shown. @param {string[]} ids @param {boolean} [presents] */
export const landing = (ids, presents = true) => {
  const s = behind.get();
  return (s.chooser ? present : library).land(s, ids, presents);
};
/** What is picked once another view is in front. @param {State} s @param {{view: State["view"]}} to */
export const movedTo = (s, to) => (s.chooser ? present : library).move(s, to);
