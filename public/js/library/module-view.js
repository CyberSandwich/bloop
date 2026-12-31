// The large view's hold on a module file's game: its box, and what is asked of the game on show. What plays it
// (module-play.js, then the rules, the views and game.js) loads with the first module opened, so a library with none,
// and every one while modules are off, fetches no module code.
/** @import {Item} from "./tree.js" */
/** @import {Game} from "./module-play.js" */
import { lostPart } from "../core/reload.js";
import { el } from "../core/ui.js";

/** The one game on show: the large view holds one item. @type {Game | null} */
let shown = null;

/** Ends the game on show, its views and their timers with it. */
export function stopModule() {
  shown?.stop();
  shown = null;
}

/** What is typed in the game on show goes into it now: Present asks, so that the room sees it. */
export const settleModule = () => shown?.settle();

/** Whether this file's game stands: the large view then leaves its box alone, whatever the list says of the row. @param {string} id */
export const moduleOn = (id) => shown?.id === id;

/** The box of a module file, the same node for as long as the file is shown: a redraw of the view never restarts it. @param {Item} it */
export function moduleBox(it) {
  if (shown?.id === it.id) return shown.node;
  stopModule();
  const node = el("div", { class: "fm-module" });
  let over = false;
  /** @type {Game} */
  const game = {
    id: it.id,
    node,
    ends: [],
    views: [],
    over: () => over,
    settle() {
      for (const view of game.views) void view.settle();
    },
    stop() {
      // A view may still send what was typed.
      for (const end of game.ends) end();
      over = true;
    },
  };
  shown = game;
  void import("./module-play.js")
    .then((m) => (over ? undefined : m.play(it, game)))
    .catch((error) => {
      console.error("module did not load", error);
      if (!over) node.replaceChildren(lostPart("Didn't Load", "fm-module-failed"));
    });
  return node;
}
