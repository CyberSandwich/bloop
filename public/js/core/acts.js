// What a phone does in a module, sent one act at a time: the owner's (core/remote-module.js) and a player's (join/play.js).
/** @import {ErrorCode, ModuleCommand} from "../../../src/shared/protocol.ts" */
import { nextSeq } from "./demo.js";

/** Sent again with the same `seq`, so an act whose answer was lost counts once. */
const TRIES = 3;
const AGAIN_MS = 1000;

/**
 * The acts of one module, sent in order and one at a time: each ends in a `draw`. What still waits goes with one that was
 * given up, since it was tapped on a game that is not there.
 * @template View
 * @typedef {{ok: true, value: View} | {ok: false, error: ErrorCode}} Answer
 */
/**
 * @template View
 * @param {object} io
 * @param {(step: Omit<ModuleCommand, "item">) => Promise<Answer<View>>} io.send
 * @param {() => {seq: number} | null} io.game as this phone last heard it
 * @param {(view: View) => void} io.adopt @param {(code: ErrorCode) => void} io.refused @param {() => void} io.draw
 * @param {() => number} io.now the server's time: it refuses a number far ahead of its own clock
 */
export function createActs({ send, game, adopt, refused, draw, now }) {
  /** @typedef {Pick<ModuleCommand, "do" | "act">} Step */
  /** @type {{step: Step, done?: ((heard: boolean) => void) | undefined}[]} */
  let waiting = [];
  let busy = false;
  let last = 0;

  /** @param {Omit<ModuleCommand, "item">} step */
  async function sent(step) {
    for (let tries = 1; ; tries += 1) {
      const res = await send(step);
      if (res.ok || tries === TRIES || !["offline", "service_down"].includes(res.error)) return res;
      await new Promise((done) => setTimeout(done, AGAIN_MS));
    }
  }

  async function run() {
    busy = true;
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      let ended = [next];
      last = nextSeq(Math.max(last, game()?.seq ?? 0), now());
      const res = await sent({ ...next.step, seq: last });
      if (res.ok) adopt(res.value);
      else {
        ended = [next, ...waiting];
        waiting = [];
        refused(res.error);
      }
      draw();
      for (const { done } of ended) done?.(res.ok);
    }
    busy = false;
  }

  return {
    /** @param {Step} step @param {(heard: boolean) => void} [done] after the draw that ends it; `heard`: not given up */
    push(step, done) {
      waiting.push({ step, done });
      if (!busy) void run();
    },
    drop() {
      waiting = [];
    },
  };
}
