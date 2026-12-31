// How the phone's chooser ticks a folder, and a file that is converted meanwhile; apart from library/tree.js, as /library loads that first and never asks this.
/** @import {Tree} from "../library/tree.js" */
import { closure } from "../library/places.js";
import { everyItem, tickable } from "../library/tree.js";

/**
 * A chooser's folder follows its files: ticked while every file in it is (one not `tickable` does not count), else not, and
 * in `some` while only some are. A folder with no file to count stays as it was. A file not `tickable` loses its tick.
 * `sel` comes back itself when nothing changed.
 * @param {Tree} tree @param {ReadonlySet<string>} sel @returns {{sel: ReadonlySet<string>, some: Set<string>}}
 */
export function followed(tree, sel) {
  const next = new Set(sel);
  /** @type {Set<string>} */
  const some = new Set();
  let changed = false;
  for (const folder of everyItem(tree)) {
    if (!folder.isFolder) {
      if (!tickable(folder) && next.delete(folder.id)) changed = true;
      continue;
    }
    const files = closure(tree, folder.id).filter((id) => {
      const item = tree.byId.get(id);
      return !item?.isFolder && tickable(item);
    });
    if (files.length === 0) continue;
    const on = files.filter((id) => sel.has(id)).length;
    const all = on === files.length;
    if (all !== sel.has(folder.id)) {
      changed = true;
      if (all) next.add(folder.id);
      else next.delete(folder.id);
    }
    if (on && !all) some.add(folder.id);
  }
  return { sel: changed ? next : sel, some };
}

/**
 * The ticks files lose because they are being converted: each is given back once a screen can show its file, unless its owner took
 * the tick off a folder around it meanwhile.
 */
export function returning() {
  /** @type {Set<string>} */
  const due = new Set();
  return {
    /** Presented, or a new list: what was ticked before is over. */
    forget: () => due.clear(),
    /**
     * @param {Tree} tree @param {ReadonlySet<string>} had the ticks as they last stood @param {ReadonlySet<string>} sel as they are now
     * @returns {{sel: ReadonlySet<string>, lost: string[]}} `sel` with those given back; `lost`: who loses its tick now, to be told once
     */
    take(tree, had, sel) {
      for (const id of had) if (!sel.has(id)) for (const k of closure(tree, id)) due.delete(k);
      const at = (/** @type {string} */ id) => tree.byId.get(id);
      // One tapped while it is being converted never had a tick (`had`): it is told why, as ever.
      const lost = [...sel].filter(
        (id) =>
          had.has(id) && !due.has(id) && at(id)?.status === "converting" && at(id)?.days === 0 && !tickable(at(id)),
      );
      for (const id of lost) due.add(id);
      const back = [...due].filter((id) => at(id)?.days === 0 && tickable(at(id)));
      for (const id of back) due.delete(id);
      return { sel: back.length ? new Set([...sel, ...back]) : sel, lost };
    },
  };
}
