// How the phone's chooser ticks a folder; apart from library/tree.js, as /library loads that first and never asks this.
/** @import {Tree} from "../library/tree.js" */
import { closure, tickable } from "../library/tree.js";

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
  for (const folder of tree.all) {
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
