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
