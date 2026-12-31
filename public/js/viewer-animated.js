// The room screen's animated view (viewer.js): one player frame over the live deck's page images, on the item on stage
// only. The images are the floor: any failure removes the frame and leaves them (core/animated.js says why, once). An
// image has every build on it, so the viewer shows a page's only once they are all called (`clicks`), and waits for the
// player up to PATIENCE_MS. Lazy: loaded for the first live deck that carries motion (design rule 6).
/** @import {Page} from "./core/steps.js" */
import { open as openFrame } from "./core/animated.js";
import { pagePlan, resolve } from "./core/steps.js";

/** A room looks at the last slide, or the loader, this long at most before the player; then at images until it is ready. */
const PATIENCE_MS = 10_000;

/**
 * @param {object} deps
 * @param {Element} deps.host where the frame goes, over the page images
 * @param {string} deps.title the frame's accessible name
 * @param {() => void} deps.ready the deck's builds are known: the place may now carry them
 * @param {() => void} deps.staged the frame has taken the stage
 * @param {() => void} deps.late the player is slow: the item is on images until `ready` says otherwise
 * @param {(key: string) => void} deps.failed the frame is gone; the item stays on images
 * @param {typeof openFrame} [deps.open]
 */
export function createAnimator({ host, title, ready, staged, late, failed, open = openFrame }) {
  /**
   * @type {{key: string, pages: Page[], handle: ReturnType<typeof openFrame> | null, known: boolean, live: boolean,
   *   timer: ReturnType<typeof setTimeout> | undefined, armed: boolean, at: {page: number, step: number} | null} | null}
   */
  let cur = null;

  function stop() {
    clearTimeout(cur?.timer);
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
      clearTimeout(one.timer);
      if (one.known) return;
      one.known = true;
      ready();
    };
    handle.onState = (state) => {
      if (one.live || state.page !== one.at?.page || state.step !== one.at.step) return;
      // The page image has every build on it: it stands for that place only, and only until the first move.
      if (!one.armed && state.step === state.steps) return;
      one.live = true;
      handle.frame.classList.add("is-live");
      staged();
    };
    handle.onFail = () => lose(one);
    if (one.at) handle.go(one.at.page, one.at.step);
    if (cur !== one) return;
    one.timer = setTimeout(() => {
      one.known = false;
      late();
    }, PATIENCE_MS);
    one.known = true;
    ready();
  }

  /** @param {NonNullable<typeof cur>} one */
  function lose(one) {
    if (cur !== one) return;
    clearTimeout(one.timer);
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
          known: false,
          live: false,
          timer: undefined,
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

    /** The place for a request, builds counted once the deck's timing is known; null while the item is on images. */
    resolve(/** @type {string} */ key, /** @type {number} */ page, /** @type {number} */ step) {
      return cur?.key === key && cur.known ? resolve(cur.pages, page, step) : null;
    },

    /** The builds the page's image would give away: null while its timing is unknown, 0 once the player is late. */
    clicks(/** @type {string} */ key, /** @type {number} */ page) {
      if (cur?.key !== key || !cur.pages.length) return null;
      return cur.known ? (cur.pages[page - 1]?.clicks ?? 0) : 0;
    },

    /** Whether the frame shows the page (else the images are on show). */
    live: () => !!cur?.live,

    stop,
  };
}
