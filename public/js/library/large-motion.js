// Presenting a deck that moves: its own transitions and builds, by the room screen's player (viewer-animated.js) and its
// count of builds (core/builds.js). The frame stands on the stage beside the slide, whose page images are the floor: until
// it is ready, and for good where it fails, the images show and turn as any deck's (library-large.css puts them over it).
// Loaded by large.js for the first such deck presented.
/** @import {Item} from "./tree.js" */
import { createBuilds, walk } from "../core/builds.js";
import { ANIMATED_TITLE } from "../core/copy-screen.js";
import { END } from "../core/steps.js";
import { createAnimator } from "../viewer-animated.js";
import { readerOf } from "./media.js";

/**
 * @param {object} o
 * @param {HTMLElement} o.stage where the frame goes
 * @param {() => void} o.changed the frame took the stage or left it
 */
export function createMotion({ stage, changed }) {
  /** The deck presented. @type {Item | null} */
  let item = null;
  let page = -1;
  let begun = false;
  /** Its frame failed: images until it is presented again. */
  let lost = false;
  const builds = createBuilds((n, step) => (item ? animator.resolve(item.id, n, step) : null));
  const animator = createAnimator({
    host: stage,
    title: ANIMATED_TITLE,
    ready() {
      page = builds.ready(page);
      follow();
    },
    staged: changed,
    late() {
      builds.late();
      changed();
    },
    failed() {
      lost = true;
      builds.drop();
      changed();
    },
  });

  /** Takes the frame to the page and build on show, once the deck's reader is in. */
  function follow() {
    const reader = item && readerOf("large", item.id);
    if (!item || !reader || lost) return;
    const target = {
      key: item.id,
      bundle: new URL(reader.base, location.href).href,
      pages: item.pages,
      timing: async () => reader.deck.timing?.(),
    };
    // The animator keeps the first page's image until a move, as a room may not have seen its builds. Here the page was
    // looked at before: a place asked for and changed at once counts as a move, so the frame takes the stage when ready.
    if (!begun) animator.sync(target, page + 1, END);
    begun = true;
    animator.sync(target, page + 1, builds.step);
  }

  const next = (/** @type {number} */ dir) =>
    item && walk({ page: page + 1, step: builds.step, steps: builds.steps }, dir, item.pages);

  function stop() {
    animator.stop();
    builds.drop();
    [item, page, begun, lost] = [null, -1, false, false];
  }

  return {
    /** Shows page `at` (0-based) of the deck presented; the same place again changes nothing. @param {Item} it @param {number} at */
    show(it, at) {
      if (item?.id !== it.id) stop();
      item = it;
      if (at !== page) page = builds.settle(at, 0);
      follow();
    },
    /** Whether the frame has the stage, and with it every turn. */
    live: () => animator.live(),
    /** Whether a build or a page lies that way. @param {number} dir */
    can: (dir) => next(dir) !== null,
    /** One build or page on; the page (0-based) it is on then. @param {number} dir */
    step(dir) {
      const to = next(dir);
      if (to) page = builds.settle(to.page - 1, to.step);
      follow();
      return page;
    },
    stop,
  };
}
