// Which commands a row's menu holds, for the items it is about: the groups the item's own actions, what it is, where its
// copies go and Trash alone, as Finder orders them. Pure: the menu then shows each that applies (menus.js).
/** @import {State} from "./state.js" */
/** @import {Item} from "./tree.js" */
import { playerOf } from "../shared/links.js";
import { viewable } from "./source.js";
import { picking } from "./state.js";
import { isLink } from "./tree.js";

/**
 * The command ids of a row's menu, "-" between groups. `one`: the item it is about, none when it is about several.
 * @param {{s: State, phone: boolean, one: Item | undefined}} c
 * @returns {string[]}
 */
export function rowEntries({ s, phone, one }) {
  const tick = phone && !picking(s) ? ["select", "-"] : [];
  if (s.view === "trash")
    return [...tick, ...(one && viewable(one) ? ["open", "-"] : []), "restore", "-", "delete-now"];
  const common = ["copy", "move", "folder-with", "download", "-", "trash"];
  if (!one) return [...tick, ...common];
  // Where the item is shown away from its own folder (a pin, Recents, a type, a search): Finder's Show in Enclosing Folder.
  const away = s.view !== "files" || s.found !== null || one.parent !== s.folder;
  return [
    ...tick,
    ...(one.status === "failed"
      ? ["retry", "support"]
      : isLink(one)
        ? ["open", ...(playerOf(one.url ?? "") ? ["open-tab"] : [])]
        : viewable(one)
          ? ["open"]
          : []),
    ...(away ? ["reveal"] : []),
    "-",
    "rename",
    // Get Info only where its details are not already on screen in the pane.
    ...(s.paneOn && s.sel.size > 0 && !phone ? [] : ["info"]),
    "share",
    "pin",
    "unpin",
    "-",
    ...common,
  ];
}
