// The chooser's ticked files at a glance, in the top row: their pictures as the list draws them (library/list.js
// `picture`), a folder ticked whole as itself with its number, as many as the pill holds, then "+X" for the rest, or "No
// Files Selected".
// Nothing in the Library shows a selection as pictures, so this part is the phone's own.
/** @import {createStore} from "../library/state.js" */
import { CHOOSER } from "../core/copy-chooser.js";
import { fit } from "../core/placement.js";
import { setRing } from "../core/tiles.js";
import { el } from "../core/ui.js";
import { leaves, ticksOf } from "../library/chosen.js";
import { picture } from "../library/list.js";
import { everyItem } from "../library/tree.js";
import { ringKind } from "./dress.js";

/** What a folder at an end of the pill stands further in than a round picture, for its corners to clear the round end. */
const CORNER = 6;

/**
 * @param {ReturnType<typeof createStore>} store
 * @returns {HTMLElement} the pill, for the page to place
 */
export function mountPicked(store) {
  const pill = el("div", { class: "framed fm-store fm-picked", id: "picked", role: "img" });
  /** The pill's inner width, as the window last laid it out. */
  let width = 0;

  function paint() {
    const s = store.get();
    const { tree, sent } = s;
    const sel = ticksOf(s);
    const ids = tree ? leaves(tree, sel) : [];
    // What stands for them: a ticked folder for all in it.
    const tops = tree ? everyItem(tree).filter((it) => sel.has(it.id) && !(it.parent && sel.has(it.parent))) : [];
    const corners = CORNER * [tops[0], tops.at(-1)].filter((it) => it?.isFolder).length;
    pill.style.setProperty("--picks", String(tops.length));
    pill.style.setProperty("--corners", `${corners}px`);
    const words = ids.length ? CHOOSER.picked(ids.length) : CHOOSER.none;
    pill.setAttribute("aria-label", words);
    pill.classList.toggle("is-none", ids.length === 0);
    if (!tree || ids.length === 0) return pill.replaceChildren(words);
    // The "+X" takes one tile's place: every place is a tile and its gap.
    const cs = getComputedStyle(pill);
    const [tile, gap] = [
      Number.parseFloat(cs.getPropertyValue("--pick-tile")) || 1,
      Number.parseFloat(cs.columnGap) || 0,
    ];
    const places = Math.max(1, Math.floor((width - corners + gap) / (tile + gap)));
    const shown = tops.length <= places ? tops.length : places - 1;
    pill.replaceChildren(
      ...tops.slice(0, shown).map((it) => {
        const look = it.isFolder ? "fm-pic is-folder" : "fm-pic";
        const pic = el("span", { class: look, "aria-hidden": "true" }, picture(it, true));
        if (it.status === "uploading") {
          ringKind(pic, it);
          setRing(pic, sent?.[it.id] ?? 0);
        }
        return pic;
      }),
      ...(shown < tops.length ? [el("span", { class: "fm-over" }, [CHOOSER.over(tops.length - shown)])] : []),
      // Shown in the pictures' place where they do not fit (choose.css).
      el("span", { class: "fm-sum" }, [words]),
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
