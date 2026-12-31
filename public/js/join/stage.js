// What one joins, in a line and an icon: the module on the stage, from a view's `stage`. Lazy (join.js), with the first view
// that has one; the icons and the modules' names are the lists every page draws from.
/** @import {JoinStage} from "../../../src/shared/contract/join.ts" */
import { moduleIcon } from "../core/module-icons.js";
import { byId, icon } from "../core/ui.js";
import { MODULES } from "../modules/index.js";

const tile = byId("tile");
/** The page's own icon, for as long as nothing is on the stage. */
const own = [...tile.children];

/** Of a module with several faces, the one that stands. @type {Record<NonNullable<JoinStage["kind"]>, string>} */
const KINDS = { quiz: "Quiz", word: "Poll", stopwatch: "Stopwatch", timer: "Timer" };

/**
 * Puts the icon of what is on the stage on the tile. Its title is there only while the big screen prints it, which the server
 * says; else the line is the module's own word.
 * @param {JoinStage | undefined} stage @returns {string} the line; "" for nothing, and for a module unknown here
 */
export function wear(stage) {
  if (!stage) {
    tile.replaceChildren(...own);
    return "";
  }
  const { module, title, kind } = stage;
  tile.replaceChildren(icon(moduleIcon(module, title || kind)));
  return title || (kind ? KINDS[kind] : (MODULES[module]?.name ?? ""));
}
