// The one way a page puts a module on show: the big screen, the phone and the library's large view all come through here.
// It loads the view with its sheet, hands it all it may reach, and catches what it throws, so a module at fault leaves
// the page's own controls working.
/** @import {Who} from "../contract.js" */
/** @import {Entry} from "../view.js" */
import { styled } from "../../core/sheet.js";
import { still } from "../../core/still.js";
import { el, setText } from "../../core/ui.js";
import { isPlain, watch } from "./plain.js";

/**
 * @param {Entry} entry
 * @param {"stage" | "remote" | "player" | "audience"} side
 * @param {HTMLElement} host it gets a box of the module's own beside whatever stands there, and only that box goes at the end
 * @param {{id: string, act: (act: any, done?: (heard: boolean) => void) => void, reset?: (() => void) | undefined, now: () => number, who: Who, failed: (error: unknown) => void}} page `act`: the page
 *   answers each one with a `draw`, a refused one too (view.d.ts); `failed`: the module threw and is gone; the page shows
 *   its card
 * @returns {Promise<{draw: (seen: unknown) => void, stop: () => void, settle: () => boolean | Promise<boolean>}>} rejects when the view did not load; a page that
 *   has gone on to something else meanwhile calls `stop` at once
 */
export async function open(entry, side, host, { id, act, reset, now, who, failed }) {
  const load = /** @type {Entry["stage"]} */ (entry[side]);
  const [{ default: view }] = await Promise.all([load(), entry.sheet ? styled(entry.sheet) : undefined]);
  const box = el("div", { class: "module" });
  // It stands empty before the first word: a region that arrives with its text is not read out.
  const spoken = el("p", { class: "sr", role: "status" });
  const own = el("div", {}, [box, spoken]);
  // No box to the layout: the view's box stands in the host as if it were put there itself.
  own.style.setProperty("display", "contents");
  host.append(own);
  const frames = watch(own);
  /** @type {ReturnType<typeof view.mount> | null} */
  let shown = null;
  let over = false;
  /** On its way out: what the view sends from its `stop` is still taken, and drawn where the page answers at once. */
  let leaving = false;

  const stop = () => {
    if (leaving) return;
    leaving = true;
    try {
      shown?.stop();
    } catch (error) {
      console.error("module stop failed", error);
    }
    over = true;
    frames.stop();
    own.remove();
  };
  /** @param {() => void} step */
  const guarded = (step) => {
    if (over) return;
    try {
      step();
    } catch (error) {
      stop();
      failed(error);
    }
  };

  /** What is typed may not have gone: the page says so and goes on. @param {unknown} error */
  const kept = (error) => {
    console.error("module settle failed", error);
    return false;
  };
  const settle = () => {
    try {
      const sent = over || (shown?.settle?.() ?? true);
      return typeof sent === "boolean" ? sent : sent.catch(kept);
    } catch (error) {
      return kept(error);
    }
  };

  guarded(() => {
    shown = view.mount(box, {
      id,
      act: (a, done) => void (over || act(a, done)),
      reset,
      now,
      who,
      get still() {
        return isPlain() || still();
      },
      say: (text) => setText(spoken, text),
    });
  });
  return {
    draw: (seen) =>
      guarded(() => {
        shown?.draw(seen);
        frames.drawn();
      }),
    stop,
    settle,
  };
}
