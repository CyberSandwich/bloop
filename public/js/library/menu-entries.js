// Which commands a row's menu holds, for the items it is about: the groups the item's own actions, what it is, where its
// copies go and Trash alone, as Finder orders them. Pure: the menu then shows each that applies (menus.js).
/** @import {State} from "./state.js" */
/** @import {Item} from "./tree.js" */
import { playerOf } from "../shared/links.js";
import { viewable } from "./source.js";
import { choosing, picking } from "./state.js";
import { isLink, placeOf } from "./tree.js";

/** What opens an item, or mends it. In a session's list a press does, and a link opens here from its menu alone. @param {State} s @param {Item} one */
function opening(s, one) {
  if (one.status === "failed") return ["retry", "support"];
  if (s.show) return isLink(one) ? ["open-tab"] : [];
  if (isLink(one)) return ["open", ...(playerOf(one.url ?? "") ? ["open-tab"] : [])];
  return viewable(one) ? ["open", ...(s.guest ? ["present"] : [])] : [];
}

/**
 * The command ids of a row's menu, "-" between groups. `one`: the item it is about, none when it is about several.
 * @param {{s: State, phone: boolean, one: Item | undefined}} c
 * @returns {string[]}
 */
export function rowEntries({ s, phone, one }) {
  const tick = phone && !picking(s) ? ["select", "-"] : [];
  if (s.view === "trash")
    return [...tick, ...(one && viewable(one) ? ["open", "-"] : []), "restore", "-", "delete-now"];
  // Out of a session's list an item goes where Trash is elsewhere, and stays in the library.
  const off = s.show ? "unlist" : "trash";
  const common = ["copy", "move", "folder-with", "download", ...(s.guest ? ["save"] : []), "-", off];
  const approval = ["to-page", "preselect", "unpreselect"];
  if (!one) return [...tick, ...approval, "-", ...common];
  // Where the item is shown away from its own folder (a pin, Recents, a type, a search): Finder's Show in Enclosing Folder.
  const away = s.view !== "files" || s.found !== null || one.parent !== placeOf(s);
  return [
    ...tick,
    ...opening(s, one),
    ...(away ? ["reveal"] : []),
    "-",
    "rename",
    // Get Info only where its details are not already on screen in the pane.
    ...(s.paneOn && !phone && (choosing(s) ? s.peek === one.id : s.sel.size > 0) ? [] : ["info"]),
    ...approval,
    "pin",
    "unpin",
    "-",
    ...common,
  ];
}
