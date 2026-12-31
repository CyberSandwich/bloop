// A module of the session on show, on the big screen (viewer-module.js) and on the phone (core/remote-module.js): its view
// is opened by the one way there is (modules/kit/open.js) and drawn from the game the page's view carries.
/** @import {GameView, Item, Shown} from "../../../src/shared/protocol.ts" */
/** @import {AnyRules, Who} from "../modules/contract.js" */
import { MODULES } from "../modules/index.js";
import { open } from "../modules/kit/open.js";
import { staged } from "../shared/stage.js";

/** @typedef {{items: Item[], shown: Shown | null, game?: Pick<GameView, "item" | "version" | "state"> | undefined}} Held What the pages' views say of it. */

/**
 * @param {Extract<Item, {kind: "module"}>} item
 * @param {"stage" | "remote" | "player" | "audience"} side
 * @param {HTMLElement} host
 * @param {object} page
 * @param {() => Held | null} page.view the page's view as it now is
 * @param {(act: unknown, done?: (heard: boolean) => void) => void} page.act answered with a `draw`, then `done`, whatever came of it
 * @param {() => void} [page.reset] the owner's alone
 * @param {() => number} page.now the server's clock
 * @param {Who} page.who
 * @param {() => void} page.changed it is `ready` (drawn once) or has `failed`: a module that did not load, that threw, that
 *   the server holds no game of, or whose game another version wrote
 */
export function openGame(item, side, host, { view, act, reset, now, who, changed }) {
  /** @type {Awaited<ReturnType<typeof open>> | null} */
  let shown = null;
  let version = 0;
  let over = false;
  /** `stepless`: the module keeps no steps, so there is never one to undo. */
  const on = { ready: false, failed: false, stepless: false, draw, stop, settle: () => shown?.settle() ?? true };

  /** @param {unknown} [error] */
  function fail(error) {
    if (over || on.failed) return;
    console.error("module did not load", error ?? item.module);
    on.ready = false;
    on.failed = true;
    shown?.stop();
    changed();
  }

  /** The game as the page's view has it; before the server knows that this item is on the stage, there is none to draw. */
  function draw() {
    const held = view();
    if (over || on.failed || !shown || !held) return;
    const { game } = held;
    if (game?.item === item.id && game.version === version) {
      shown.draw(game.state);
      if (on.ready || on.failed) return;
      on.ready = true;
      changed();
    } else if (staged(held.items, held.shown)?.id === item.id) fail();
  }

  function stop() {
    over = true;
    shown?.stop();
  }

  async function start() {
    const entry = Object.hasOwn(MODULES, item.module) ? MODULES[item.module] : undefined;
    if (!entry) throw new Error(`no module ${item.module}`);
    const [rules, opened] = await Promise.all([
      entry.rules(),
      open(entry, side, host, { id: item.id, act, reset, now, who, failed: fail }),
    ]);
    const known = /** @type {AnyRules} */ (rules.default);
    version = known.version;
    on.stepless = !known.limits.undo;
    if (over) return opened.stop();
    shown = opened;
    draw();
  }
  start().catch(fail);
  return on;
}
