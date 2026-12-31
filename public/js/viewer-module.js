// A module on the big screen, as one of the viewer's Shots (viewer-media.js): it fills the stage and is drawn from the
// game the view carries. Loaded with the first module on the stage.
/** @import {Item, ScreenView} from "../../src/shared/protocol.ts" */
/** @import {Shot} from "./viewer-media.js" */
import { openGame } from "./core/open-game.js";
import { styled } from "./core/sheet.js";
import { el } from "./core/ui.js";
import { MODULES } from "./modules/index.js";

await styled("/css/module-box.css");

/** The stage's shape where the window does not give it one. */
const RATIO = 16 / 9;

/**
 * @param {Extract<Item, {kind: "module"}>} item
 * @param {{view: () => ScreenView | null, now: () => number, changed: () => void}} page
 * @returns {Shot & {draw: () => void}}
 */
export function playOn(item, { view, now, changed }) {
  const node = el("div", { class: "module-stage", role: "group" });
  // The room's screen looks on: a tap on it changes nothing, and the view is given back what stands.
  const on = openGame(item, "stage", node, {
    view,
    now,
    changed,
    act: () => on.draw(),
    who: { role: "screen", seat: 0 },
  });
  const game = on.draw;
  /** The code people join this module by, over it. @type {ReturnType<typeof import("./join-card.js").joinCard> | null} */
  let card = null;
  let asked = false;
  const join = () => {
    const code = view()?.join;
    if (card) return card.draw(code);
    if (!code || asked) return;
    asked = true;
    import("./join-card.js").then(
      (m) => {
        // Whoever is in must see the question while others still come.
        card = m.joinCard(node, { beside: !!MODULES[item.module]?.audience });
        card.draw(view()?.join);
      },
      () => {
        asked = false;
      },
    );
  };
  return Object.assign(on, {
    node,
    ratio: RATIO,
    fraction: null,
    draw() {
      game();
      join();
    },
  });
}
