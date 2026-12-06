// How a file's run ends or waits: the ways out (a refusal, a vanished upload, the end) and the two waits (a timed one a
// file's end or a nudge cuts short, and a pause that only Resume or the end lifts). `refuse` and `gone` throw `END`,
// which the run's catch reads as already settled.
/** @import {Rec, State} from "./rec.js" */
import { END } from "./rec.js";

/**
 * @param {import("./deps.js").Deps} d
 * @param {(r: Rec, state: State) => void} set sets a state and tells the page
 */
export function createFlow(d, set) {
  /**
   * Waits `ms`; the file ending cuts it short, and so does a nudge (online, visible) when `wakeable`.
   * @param {Rec} r @param {number} ms @param {boolean} [wakeable]
   */
  const pause = (r, ms, wakeable = false) =>
    new Promise((resolve) => {
      const done = () => {
        d.clearTimeout(timer);
        r.ends.delete(done);
        r.nudges.delete(done);
        resolve(undefined);
      };
      const timer = d.setTimeout(done, ms);
      r.ends.add(done);
      if (wakeable) r.nudges.add(done);
    });

  /** Waits for Resume, or for the file's end. @param {Rec} r */
  const park = (r) =>
    new Promise((resolve) => {
      const done = () => {
        r.ends.delete(done);
        r.unpark = null;
        resolve(undefined);
      };
      r.ends.add(done);
      r.unpark = done;
    });

  /**
   * Ends a file's run in a state. Whatever it still has on the wire is cut.
   * @param {Rec} r @param {State} state @param {Partial<Rec>} [more]
   */
  function finishRec(r, state, more = {}) {
    Object.assign(r, more);
    r.stopped = true;
    for (const x of r.xhrs) x.abort();
    r.inflight.clear();
    for (const end of [...r.ends]) end();
    set(r, state);
  }
  /** @param {Rec} r @param {string} code @returns {never} */
  function refuse(r, code) {
    finishRec(r, "refused", { error: code });
    throw END;
  }
  /** The row is gone: the library keeps the file's place, as paused. @param {Rec} r @returns {never} */
  function gone(r) {
    finishRec(r, "paused", { file: null });
    throw END;
  }

  return { pause, park, finishRec, refuse, gone };
}
