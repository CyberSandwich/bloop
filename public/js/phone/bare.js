// What may be run where files are chosen with no library behind the list (a guest's, a demo's, OneDrive's; library/commands.js
// `allowGuests`): the Library's looking and picking, and the page's own ways to add. All else changes a library, so with
// none it is not offered; the list, its menus and its keys are otherwise the same.
import { GUEST } from "../library/guest.js";

const OFF = new Set(["download", "large-download", "save"]);
const ADDS = ["add", "upload", "new-folder", "add-link", "new-module"];
/** What else there is once the phone keeps folders and links itself (session-library.js): what that answers. */
const KEEPS = [
  ...["add-to", "rename", "folder-with", "move", "move-here", "move-cancel"],
  ...["trash", "restore", "delete-now", "empty-trash", "undo", "redo"],
];
export const BARE = new Set([
  ...[...GUEST].filter((id) => !OFF.has(id)),
  ...ADDS,
  "side",
  "side-close",
  "sec",
  "reload",
]);
export const KEEPING = new Set([...BARE, ...KEEPS]);
