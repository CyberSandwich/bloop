// The room screen's animated view (viewer.js): one player frame over the live deck's page images, on the item on stage
// only. The images are the floor: they paint first, the frame swaps in at the first move after it is ready, and any
// failure removes it and leaves the page's image where it was (core/animated.js says why, once). Lazy: loaded for the
// first live deck that carries motion (design rule 6).
/** @import {Page} from "./core/steps.js" */
import { open as openFrame } from "./core/animated.js";
import { END, pagePlan, resolve } from "./core/steps.js";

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
 * @param {object} deps
 * @param {Element} deps.host where the frame goes, over the page images
 * @param {string} deps.title the frame's accessible name
 * @param {() => void} deps.ready the frame can show builds: the place may now carry them
 * @param {(key: string) => void} deps.failed the frame is gone; the item stays on images
 * @param {typeof openFrame} [deps.open]
 */
export function createAnimator({ host, title, ready, failed, open = openFrame }) {
  /**
   * @type {{key: string, pages: Page[], handle: ReturnType<typeof openFrame> | null, ready: boolean, live: boolean,
   *   armed: boolean, at: {page: number, step: number} | null} | null}
   */
  let cur = null;

  function stop() {
    cur?.handle?.dispose();
    cur = null;
  }

  /** @param {NonNullable<typeof cur>} one */
  function begin(one, /** @type {string} */ bundle, /** @type {unknown} */ timing, /** @type {number} */ images) {
    one.pages = pagePlan(timing);
    // A deck whose visible slides are not the pages the images show would turn pages the viewer has no image for.
    if (!one.pages.length || one.pages.length !== images) return lose(one);
    const handle = open(bundle, timing, { host, title });
    one.handle = handle;
    handle.onReady = () => {
      one.ready = true;
      ready();
    };
    handle.onState = (state) => {
      // The frame reaches a place the screen moved to since it was ready: it takes the stage from the images.
      if (!one.armed || one.live || state.page !== one.at?.page || state.step !== one.at.step) return;
      one.live = true;
      handle.frame.classList.add("is-live");
    };
    handle.onFail = () => lose(one);
    if (one.at) handle.go(one.at.page, one.at.step);
  }

  /** @param {NonNullable<typeof cur>} one */
  function lose(one) {
    if (cur !== one) return;
    one.handle?.dispose();
    cur = null;
    failed(one.key);
  }

  return {
    /**
     * Keeps the frame on `target`'s deck (opening it at the first call) and takes it to a place already resolved by
     * `place`. A null target ends any frame. The deck's bundle is on the file origin: on this origin there is no player.
     * @param {{key: string, bundle: string, pages: number, timing: () => Promise<unknown>} | null} target `pages`: the
     *   page images the viewer has
     * @param {number} page 1-based
     * @param {number} step
     */
    sync(target, page, step) {
      if (!target || new URL(target.bundle).origin === location.origin) return stop();
      if (cur?.key !== target.key) {
        stop();
        const one = {
          key: target.key,
          pages: /** @type {Page[]} */ ([]),
          handle: null,
          ready: false,
          live: false,
          armed: false,
          at: null,
        };
        cur = one;
        target
          .timing()
          .then((timing) => cur === one && begin(one, target.bundle, timing, target.pages))
          .catch(() => lose(one));
      }
      const one = /** @type {NonNullable<typeof cur>} */ (cur);
      if (one.at?.page === page && one.at.step === step) return;
      if (one.at) one.armed = true;
      one.at = { page, step };
      one.handle?.go(page, step);
    },

    walk,

    /** The place for a request, builds counted once the frame is ready; null while the item is on images. */
    resolve(/** @type {string} */ key, /** @type {number} */ page, /** @type {number} */ step) {
      return cur?.key === key && cur.ready ? resolve(cur.pages, page, step) : null;
    },

    /** Whether the frame shows the page (else the images are on show). */
    live: () => !!cur?.live,

    stop,
  };
}
