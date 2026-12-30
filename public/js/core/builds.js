// core/builds.js: the builds shown on the room screen's page and the rules for reporting them. Pure (no page); the viewer
// owns the page, this owns the step. `resolveAt(page, step)` is the animated frame's place for a 1-based page and a step
// (END allowed), or null while the deck's builds are not known here (viewer-animated.js).
import { END } from "./steps.js";

/**
 * Where Next (1) or Prev (-1) lands from a place: the next build, else the next page at step 0; the previous build, else
 * the earlier page at its last build (as the phone does, core/remote.js). Null at either end of the deck. Pages are 1-based.
 * @param {{page: number, step: number, steps: number}} at
 * @param {number} dir
 * @param {number} total the deck's pages
 * @returns {{page: number, step: number} | null}
 */
export function walk({ page, step, steps }, dir, total) {
  if (dir > 0) {
    if (step < steps) return { page, step: step + 1 };
    return page < total ? { page: page + 1, step: 0 } : null;
  }
  if (step > 0) return { page, step: step - 1 };
  return page > 1 ? { page: page - 1, step: END } : null;
}

/**
 * @param {(page: number, step: number) => {page: number, step: number, steps: number} | null} resolveAt
 */
export function createBuilds(resolveAt) {
  let step = 0;
  /** The page's builds: counted here, or, until they can be, what the phone was last told of this page. */
  let steps = 0;
  /** The build asked for before builds were known here; kept so a reload does not overwrite it. */
  let held = 0;
  /** The page `step` and `steps` are of, 0-based. */
  let on = -1;
  /** @type {{page: number, step: number, steps: number} | null} */
  let heard = null;

  return {
    /**
     * Takes the place `to` (0-based page) at build `build`; the page it lands on, 0-based (a build past the last one is the
     * next page). While no build is known here the asked one is held, over the count the phone holds for this page.
     * @param {number} to @param {number} build
     */
    settle(to, build) {
      const at = resolveAt(to + 1, build);
      const told = heard?.page === to + 1 ? heard.steps : on === to ? steps : 0;
      steps = at?.steps ?? told;
      step = at?.step ?? (build === END ? steps : Math.min(build, steps));
      held = at ? 0 : build;
      on = at ? at.page - 1 : to;
      return on;
    },

    /** The builds are known: the held one, resolved. @param {number} page 0-based */
    ready(page) {
      return this.settle(page, held);
    },

    /** The phone's place, for the turn that follows it. @param {{page: number, step?: number | undefined, steps?: number | undefined}} told */
    hear(told) {
      heard = { page: told.page, step: told.step ?? 0, steps: told.steps ?? 0 };
    },

    /** The player is slow: images, which have no builds, until it is ready. The build reached is held. */
    late() {
      held = held || step;
      step = steps = 0;
      heard = null;
    },

    /** A new item, a failed frame or the end of the session: images, nothing held. */
    drop() {
      step = steps = held = 0;
      on = -1;
      heard = null;
    },

    /**
     * Whether a turn is reported: a tap here when the page or build changed, a phone's when it landed with other builds
     * than it was told (its count is the screen's to give, and a held build waits for the frame).
     * @param {{tap: boolean, page: number, was: {page: number, step: number}}} turn `page` 0-based, landed
     */
    reports({ tap, page, was }) {
      const told = heard;
      heard = null;
      if (tap) return page !== was.page || step !== was.step;
      return !!told && held === 0 && (told.page !== page + 1 || told.step !== step || told.steps !== steps);
    },

    /** What the screen reports: the held build until the frame can show it. */
    shown: () => ({ step: held !== 0 ? held : step, steps }),

    get step() {
      return step;
    },
    get steps() {
      return steps;
    },
  };
}
