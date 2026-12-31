// What can be done with an item as it stands, one answer for the preview pane, the phone's information sheet and the large
// view's bar. Each places what it has room for and gives each act its look.
/** @import {Item} from "./tree.js" */
import { F } from "../core/copy-library.js";
import { M } from "../core/copy-library-menus.js";
import { V } from "../core/copy-library-pane.js";
import { playerOf } from "../shared/links.js";
import { downloadable, viewable } from "./source.js";
import { isLink } from "./tree.js";

/** @typedef {"open" | "open-tab" | "present" | "download" | "resume" | "retry" | "support"} ActId */
/** @typedef {{id: ActId, label: string}} Act */

/** Retries asked this visit, by file id: how many, and the ones running (the failed card stays up while they do). */
export const retries = {
  tried: new Map(/** @type {[string, number][]} */ ([])),
  running: new Set(/** @type {string[]} */ ([])),
};

/** Whether a file's failed card is up: it failed, or a retry of it is running. @param {Item} it */
export const failing = (it) => it.status === "failed" || retries.running.has(it.id);

/** @param {ActId} id @param {string} label @returns {Act} */
const act = (id, label) => ({ id, label });

/**
 * The item's acts, the one that only looks at it first. None in Trash; with no library behind the list (`bare`) Present alone.
 * A video opens in Bloop and can be left for its site; any other link only opens its site.
 * @param {Item} it @param {{trash: boolean, bare: boolean}} where @returns {Act[]}
 */
export function actsOf(it, { trash, bare }) {
  if (trash) return [];
  if (bare) return !it.isFolder && viewable(it) && it.status === "ready" ? [act("present", V.present)] : [];
  if (failing(it)) return [act("download", V.download), act("retry", V.retry), act("support", V.getHelp)];
  if (it.paused) return [act("resume", V.resume)];
  if (isLink(it)) {
    if (!it.url) return [];
    const label = playerOf(it.url) ? F.cmd.open : M.cmd.openLink;
    return [act("open", label), act("open-tab", M.cmd.openTab)];
  }
  const shows = viewable(it);
  return [
    ...(it.isFolder || shows ? [act("open", F.cmd.open)] : []),
    ...(shows ? [act("present", V.present)] : []),
    ...(downloadable(it) ? [act("download", V.download)] : []),
  ];
}
