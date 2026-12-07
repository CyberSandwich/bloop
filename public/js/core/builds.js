// core/builds.js: the builds shown on the room screen's page and the rules for reporting them. Pure (no page); the viewer
// owns the page, this owns the step. `resolveAt(page, step)` is the animated frame's place for a 1-based page and a step
// (END allowed), or null while the item is on images (viewer-animated.js).

/**
 * @param {(page: number, step: number) => {page: number, step: number, steps: number} | null} resolveAt
 */
export function createBuilds(resolveAt) {
  let step = 0;
  let steps = 0;
  /** The build a phone asked for before the frame could show builds; kept so a reload does not overwrite it. */
  let held = 0;
  /** @type {{page: number, step: number, steps: number} | null} */
  let heard = null;

  return {
    /**
     * Takes the place `to` (0-based page) at build `build`; the page it lands on, 0-based (a build past the last one is the
     * next page). On images there are no builds: step 0 of 0, the asked build held until the frame is ready.
     * @param {number} to @param {number} build
     */
    settle(to, build) {
      const at = resolveAt(to + 1, build);
      step = at?.step ?? 0;
      steps = at?.steps ?? 0;
      held = at ? 0 : build;
      return at ? at.page - 1 : to;
    },

    /** The frame is ready: the held build, resolved. @param {number} page 0-based */
    ready(page) {
      return this.settle(page, held);
    },

    /** The phone's place, for the turn that follows it. @param {{page: number, step?: number | undefined, steps?: number | undefined}} told */
    hear(told) {
      heard = { page: told.page, step: told.step ?? 0, steps: told.steps ?? 0 };
    },

    /** A new item, a failed frame or the end of the session: images, nothing held. */
    drop() {
      step = steps = held = 0;
      heard = null;
    },

    /**
     * Whether a turn is reported: a tap here when the page or build changed, a phone's when it landed with other builds
     * than it was told (not while its build is still held, so the report does not overwrite it).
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
