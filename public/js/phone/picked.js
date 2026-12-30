// The chooser's ticked files at a glance, in the top row after the logo where it fits: their pictures as the list draws
// them (library/list.js `picture`), as many as the pill holds, then "+X" for the rest, or "No Files Selected".
// Nothing in the Library shows a selection as pictures, so this part is the phone's own.
/** @import {createStore} from "../library/state.js" */
import { CHOOSER } from "../core/copy-chooser.js";
import { fit } from "../core/placement.js";
import { setRing } from "../core/tiles.js";
import { el } from "../core/ui.js";
import { picture } from "../library/list.js";
import { leaves } from "../library/tree.js";

/** @param {ReturnType<typeof createStore>} store @returns {HTMLElement} the pill, for the page to place */
export function mountPicked(store) {
  const pill = el("div", { class: "framed fm-store fm-picked", id: "picked", role: "img" });
  /** The pill's inner width, as the window last laid it out. */
  let width = 0;

  function paint() {
    const { tree, sel, sent } = store.get();
    const ids = tree ? leaves(tree, sel) : [];
    pill.setAttribute("aria-label", ids.length ? CHOOSER.picked(ids.length) : CHOOSER.none);
    if (!tree || ids.length === 0) return pill.replaceChildren(CHOOSER.none);
    // The "+X" takes one tile's place: every place is a tile and its gap.
    const cs = getComputedStyle(pill);
    const [tile, gap] = [
      Number.parseFloat(cs.getPropertyValue("--pick-tile")) || 1,
      Number.parseFloat(cs.columnGap) || 0,
    ];
    const places = Math.max(1, Math.floor((width + gap) / (tile + gap)));
    const shown = ids.length <= places ? ids.length : places - 1;
    pill.replaceChildren(
      ...ids.slice(0, shown).map((id) => {
        const it = tree.byId.get(id);
        const pic = el("span", { class: "fm-pic", "aria-hidden": "true" }, it ? picture(it, true) : []);
        if (it?.status === "uploading") setRing(pic, sent?.[id] ?? 0);
        return pic;
      }),
      ...(shown < ids.length ? [el("span", { class: "fm-over" }, [CHOOSER.over(ids.length - shown)])] : []),
    );
  }

  store.on(["tree", "sel", "sent"], paint);
  fit.add(pill, (w) => {
    width = w;
    paint();
  });
  paint();
  return pill;
}
