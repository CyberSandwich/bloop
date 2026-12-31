// How a surface fits its room: the window's bands and the one observer of the boxes that change size.

/**
 * The layout bands, each with the width it is narrower than: below the first a "phone", below the second "float" (the
 * sidebar floats over the list), wider "wide". The one place a layout width is written; a page's CSS reads the band as
 * `data-layout` and its script as the word, never a width of its own.
 */
const BANDS = /** @type {const} */ ([
  ["phone", 720],
  ["float", 980],
]);

/** Under this height the pages' thumbnails would leave the page too small. */
export const LOW = 480;

/** @param {number} width @returns {"phone" | "float" | "wide"} */
export const layoutFor = (width) => BANDS.find(([, below]) => width < below)?.[0] ?? "wide";

/** @type {Map<Element, Set<(width: number) => void>>} */
const watched = new Map();
/** @type {ResizeObserver | undefined} */
let observer;

/**
 * The one observer of the boxes a surface fits to its room. `add` runs `run` with the box's width now and after every
 * change of its size, and returns the remover.
 */
export const fit = {
  /** @param {Element} box @param {(width: number) => void} run */
  add(box, run) {
    observer ??= new ResizeObserver((entries) => {
      for (const e of entries) for (const run of watched.get(e.target) ?? []) run(e.contentBoxSize[0]?.inlineSize ?? 0);
    });
    const runs = watched.get(box) ?? new Set();
    if (runs.size === 0) observer.observe(box);
    runs.add(run);
    watched.set(box, runs);
    run(box.clientWidth);
    return () => {
      runs.delete(run);
      if (runs.size > 0) return;
      watched.delete(box);
      observer?.unobserve(box);
    };
  },
};
