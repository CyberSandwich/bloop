// The large view's bar, the same for every kind of item: one row on top of pieces as high as each other: its picture and name at
// the left, the shared bar (page count, Download, Present) in the middle, Close at the right. A phone is too narrow for
// the row: there the bar floats at the window's foot.
/** @import {Item} from "./tree.js" */
import { ICONS } from "../core/icons.js";
import { nameParts } from "../core/name.js";
import { pageCount } from "../core/page-count.js";
import { el, icon } from "../core/ui.js";
import { picture } from "./list.js";

/**
 * What the item's rows hold besides its picture, name and page count: the bar in the middle on top or, on a phone, at the
 * foot, and the row's end. Made again only when `key` changes, so focus stays on the buttons.
 * @typedef {{key: string, make: () => {apart?: HTMLElement[], mid?: HTMLElement[], end?: HTMLElement[], foot?: HTMLElement[]}, count?: string, bare?: boolean, pic?: () => Node[]}} Parts
 *   `apart`: what works the item itself (a film's sound and pause), in a bar of its own before the middle's or the foot's;
 *   `count`: what stands in the page count's place meanwhile, "" where the count has its place elsewhere; `bare`: no library is behind the item (list.js `picture`); `pic`:
 *   its small picture, where that comes by no address
 * @typedef {Parts & {pages: number, cur: number}} Shown
 */

/** The shared glass bar, nothing where it would hold nothing. @param {HTMLElement[]} parts */
const glass = (parts) => (parts.length ? [el("div", { class: "fm-controls glass" }, parts)] : []);

/** @param {{opens?: Record<string, string>}} [o] `opens`: the name is the button, with these attributes, that opens a list of what else there is */
export function createBar({ opens } = {}) {
  const pic = el("span", { class: "fm-large-pic" });
  const title = el("h2");
  const look = { class: "fm-large-name glass" };
  const name = opens
    ? el("button", { ...look, type: "button", ...opens }, [pic, title, icon(ICONS["chevron-up"], true)])
    : el("div", look, [pic, title]);
  const mid = el("div", { class: "fm-large-mid" });
  const end = el("div", { class: "fm-large-end" });
  const top = el("div", { class: "fm-large-top" }, [name, mid, end]);
  const foot = el("div", { class: "fm-controls glass", hidden: "" });
  const footApart = el("div", { class: "fm-controls glass is-apart", hidden: "" });
  let drawn = "";
  let counted = "";
  return {
    top,
    name,
    /** What stands as the page count, for the rail, which may have its place. */
    counted: () => counted,
    mid,
    end,
    foot,
    footApart,
    /** @param {Item} it @param {Shown} s */
    show(it, s) {
      // A module's name alone may say nothing of what it is: its kind stands under it, as in its row, unless it is the name.
      const kind =
        it.palette === "module" && it.label !== it.name.replace(/\.bloop$/, "")
          ? [el("span", { class: "small" }, [it.label])]
          : [];
      title.replaceChildren(...nameParts(it.name, it.ext), ...kind);
      title.title = it.name;
      const sig = [it.id, s.pages, s.bare, it.thumb, it.status, s.key].join();
      if (sig !== drawn) {
        drawn = sig;
        const parts = s.make();
        // The page count leads whichever of the two stands.
        const led = (/** @type {HTMLElement[]} */ row = []) =>
          row.length && (s.pages > 1 || s.count) && s.count !== "" ? [el("span", { class: "dots" }), ...row] : row;
        // The list's own: its thumbnail, else its kind's icon.
        pic.replaceChildren(...(s.pic?.() ?? picture(it, s.bare)));
        const low = !!parts.foot?.length;
        mid.replaceChildren(...glass(low ? [] : (parts.apart ?? [])), ...glass(led(parts.mid)));
        end.replaceChildren(...(parts.end ?? []));
        foot.replaceChildren(...led(parts.foot));
        foot.hidden = !low;
        footApart.replaceChildren(...(low ? (parts.apart ?? []) : []));
        footApart.hidden = !footApart.childElementCount;
      }
      counted = s.count ?? pageCount(s.cur, s.pages);
      const count = top.querySelector(".dots") ?? foot.querySelector(".dots");
      if (count) count.textContent = counted;
    },
  };
}
