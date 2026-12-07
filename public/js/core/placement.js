// Where a surface's controls go: the one slot check the viewer's pill and the screen's layout take (design rule 4).

/**
 * Where the controls go: the item fills the stage and they never shrink it, so they take the first free spot.
 * "under": the pill under the item, the slack holding it and an inset (item and pill centered as one block). "right":
 * the column at the stage's bottom right, the slack beside the centered item holding it. "rail": the column under the
 * side list, where it has room. Else "float": the pill over the item's foot.
 * @param {{w: number, h: number}} item @param {{w: number, h: number}} stage
 * @param {{pill: number, stackW: number, stackH: number, inset: number, rail: boolean}} need
 * @returns {"under" | "right" | "rail" | "float"}
 */
export function placeControls(item, stage, need) {
  if (stage.h - item.h >= need.pill + need.inset) return "under";
  if ((stage.w - item.w) / 2 >= need.stackW + need.inset && need.stackH <= stage.h) return "right";
  return need.rail ? "rail" : "float";
}

/**
 * The layout bands, each with the width it is narrower than: below the first a "phone", below the second "float" (the
 * sidebar floats over the list), wider "wide". The one place a layout width is written; a page's CSS reads the band as
 * `data-layout` and its script as the word, never a width of its own.
 */
const BANDS = /** @type {const} */ ([
  ["phone", 720],
  ["float", 980],
]);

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
