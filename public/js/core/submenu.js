// An item that holds more items, in both of the menu's forms: with a pointer its list opens beside its row (core/menu.js
// draws each list), on the phone it is the next sheet, led by the way back (core/menu-sheet.js).
import { placeBeside } from "./menu-keys.js";
import { linger } from "./ui.js";

/** @import {MenuItem} from "./menu.js" */

/** How long the mouse rests on an item before its items open, and before open ones give way to another row's: long enough to cross the rows between on the way to them. */
const OPEN_MS = 80;
const SWITCH_MS = 260;

/**
 * @typedef {object} List one drawn list of a menu
 * @property {HTMLElement} menu
 * @property {HTMLElement[]} buttons
 */

/**
 * Lets a list's items open their own beside it. Call it before the list's own keys are bound: the open list's keys, and
 * the ones that go into it and out of this one, are taken first.
 * @param {List & {items: MenuItem[]}} list
 * @param {object} o
 * @param {(item: MenuItem, back: () => void) => List} o.draw the item's list; `back` closes it alone
 * @param {(menu: HTMLElement, where: (size: {w: number, h: number}, slot: {w: number, h: number}) => {left: number, top: number, maxHeight: number}) => void} o.put
 * @param {() => void} [o.back] closes this list, when it is an item's own
 * @returns {{open: (i: number, enter: boolean) => void, rest: (at: number) => void}} `open`: row `i`'s list, `enter`
 *   with the focus in it; `rest`: the mouse came onto row `at`, -1 onto none
 */
export function flyOut({ menu, buttons, items }, { draw, put, back }) {
  /** The item whose list is open. @type {(List & {at: number}) | null} */
  let sub = null;
  let timer = 0;

  const shut = () => {
    clearTimeout(timer);
    if (sub?.menu.matches(":popover-open")) sub.menu.hidePopover();
    sub = null;
  };
  /** @param {number} i @param {boolean} enter */
  const open = (i, enter) => {
    clearTimeout(timer);
    const [item, button] = [items[i], buttons[i]];
    if (!item?.items || !button || item.disabled) return shut();
    if (sub?.at !== i) {
      shut();
      const next = draw(item, () => {
        shut();
        button.focus();
      });
      sub = { at: i, menu: next.menu, buttons: next.buttons };
      next.menu.addEventListener("toggle", (e) => {
        if (/** @type {ToggleEvent} */ (e).newState !== "closed") return;
        if (sub?.menu === next.menu) sub = null;
        if (sub?.at !== i) button.setAttribute("aria-expanded", "false");
        linger(next.menu, () => next.menu.remove());
      });
      // Inside this list's node, so the platform takes it for a part of the same menu and leaves this one open.
      menu.append(next.menu);
      next.menu.showPopover();
      const [row, box] = [button.getBoundingClientRect(), menu.getBoundingClientRect()];
      const pad = Number.parseFloat(getComputedStyle(next.menu).paddingTop) || 0;
      put(next.menu, (size, slot) => placeBeside({ left: box.left, right: box.right, top: row.top - pad }, size, slot));
      button.setAttribute("aria-expanded", "true");
    }
    if (enter) sub?.buttons[0]?.focus();
  };

  menu.addEventListener("keydown", (e) => {
    // A list inside this one has its own keys.
    if (sub?.menu.contains(/** @type {Node} */ (e.target))) return e.stopImmediatePropagation();
    const at = buttons.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    const into = e.key === "ArrowRight" && items[at]?.items;
    if (!into && !(back && (e.key === "ArrowLeft" || e.key === "Escape"))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (into) open(at, true);
    else back?.();
  });

  return {
    open,
    rest(at) {
      clearTimeout(timer);
      if (at < 0 || sub?.at === at || (!sub && !items[at]?.items)) return;
      // The menu may have closed under the resting mouse (Escape, a scroll) before its time was up.
      timer = setTimeout(() => menu.matches(":popover-open") && open(at, false), sub ? SWITCH_MS : OPEN_MS);
    },
  };
}

/**
 * The phone's form of an item's list: a sheet of its own, its first row the way back.
 * @param {MenuItem} item @param {() => void} again opens the sheet it came from
 */
export const sheetOf = ({ label, items = [], back }, again) => ({
  label,
  items: [...(back ? [{ ...back, run: again }, /** @type {const} */ ("-")] : []), ...items],
  titled: true,
});
