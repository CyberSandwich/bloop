// The viewer's item list: a popover under the name of the item on stage, which is its button. Other files' names never
// stand on the room's wall.
/** @import {ScreenView} from "../../src/shared/protocol.ts" */
import { pagesOf, thumbOf } from "./core/demo.js";
import { itemName } from "./core/format.js";
import { ICONS } from "./core/icons.js";
import { linkRow, picFace, splitAt } from "./core/rows.js";
import { el, icon, show } from "./core/ui.js";

/**
 * @param {object} parts
 * @param {HTMLElement} parts.side @param {HTMLElement} parts.list @param {HTMLElement} parts.handle
 * @param {(i: number) => void} parts.select a file row was chosen
 */
export function createRail({ side, list, handle, select }) {
  const close = () => {
    if (side.matches(":popover-open")) side.hidePopover();
  };

  return {
    /** The rows, by position; a converted file's thumbnail is its bundle's once the link is known. @param {ScreenView} v @param {Map<string, string>} bundles */
    build(v, bundles) {
      const split = splitAt(v.items);
      list.replaceChildren(
        ...v.items.map((item, i) => {
          const face = picFace(item, thumbOf(item, v, bundles.get(item.id)));
          const row =
            item.kind === "link"
              ? linkRow(item.url, "item", face)
              : item.kind === "file"
                ? el("button", { type: "button", class: "item" }, face)
                : el("div", { class: "item" }, face);
          if (item.kind === "file") row.addEventListener("click", () => select(i));
          // The demo's pages are files of this site; a live deck's are read from its bundle.
          if (v.mode === "demo") pagesOf(item, v)?.map((s) => (new Image().src = `${s}.avif`));
          return el("li", i === split ? { class: "split" } : {}, [row]);
        }),
      );
    },

    /** The list shows with two items or more; the row on stage is marked, and the handle names it. @param {ScreenView} v @param {number} at */
    mark(v, at) {
      const many = v.items.length > 1;
      show(side, many);
      show(handle, many);
      for (const [i, li] of [...list.children].entries()) {
        const row = li.firstElementChild;
        if (i === at) row?.setAttribute("aria-current", "true");
        else row?.removeAttribute("aria-current");
      }
      const item = v.items[at];
      if (!item) return;
      handle.replaceChildren(
        el("span", {}, [itemName(item)]),
        el("span", { class: "sr" }, [`, ${v.items.length} Items`]),
        icon(ICONS["chevron-up"], true),
      );
    },

    close,
    /** Whether `t` is inside the list: a key there is the list's. @param {EventTarget | null} t */
    contains: (t) => t instanceof Element && side.contains(t),
    clear() {
      list.replaceChildren();
    },
    hide() {
      for (const part of [side, handle]) show(part, false);
      close();
    },
  };
}
