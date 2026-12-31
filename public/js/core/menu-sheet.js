// The menu's phone form (core/menu.js is its desktop one): a modal sheet holding the same items as a card, a title card
// above them when the menu is about one thing, and the sheet's foot bar under it with Done. The sheet closes before an item runs.
import { menuKeys, menuNodes, openMenu } from "./menu.js";
import { cutAt } from "./menu-keys.js";
import { openModal } from "./modal.js";
import { sheetOf } from "./submenu.js";
import { el } from "./ui.js";

/** As long as a finger may be on its way to a row that has just changed. */
const STILL_MS = 500;

/**
 * A file manager's menu (the Library's, the chooser's) in its layout's form: this sheet on the phone, else menu.js's
 * popover in the file manager's look. Both are drawn by library-menus.css, which the page loads first.
 * @param {boolean} phone
 * @param {{label: string, items: readonly (import("./menu.js").MenuItem | "-")[], done: string,
 *   at?: {x: number, y: number, up?: boolean}, opener?: HTMLElement, titled?: boolean,
 *   closed?: () => void}} o
 */
export const openFileMenu = (phone, { label, items, done, at, opener, titled, closed }) =>
  phone
    ? openSheetMenu({ label, items, done, titled, closed })
    : openMenu({ label, items, at, opener, look: "fm-menu", closed });

/**
 * @param {object} o
 * @param {string} o.label the sheet's accessible name, and its title card's text
 * @param {readonly (import("./menu.js").MenuItem | "-")[]} o.items
 * @param {string} o.done the foot bar's Done label
 * @param {boolean} [o.titled] shows `label` as a card above the items (a menu about one thing)
 * @param {() => void} [o.closed] runs once the sheet has closed, however it closed
 * @returns {{close: () => void, redraw: (items: readonly (import("./menu.js").MenuItem | "-")[]) => void}} `redraw`: other
 *   rows in the open sheet; nothing happens when they read the same
 */
export function openSheetMenu(o) {
  const { label, items: list, done, titled = false, closed } = o;
  /** Rows that have just come take no tap: it was meant for what stood there. */
  let still = false;
  const rowsOf = (/** @type {typeof list} */ from) => {
    const { nodes, buttons, items } = menuNodes(from);
    const menu = el("div", { class: "sheet-menu", role: "menu", "aria-label": label }, nodes);
    for (const [i, button] of buttons.entries())
      button.addEventListener("click", () => {
        const item = items[i];
        if (still || !item || item.disabled) return;
        dialog.close();
        if (item.items) openSheetMenu({ ...sheetOf(item, () => void openSheetMenu(o)), done });
        else item.run?.();
      });
    menuKeys(menu, buttons, () => dialog.close());
    return { menu, buttons, words: items.map((it) => it.label) };
  };
  let now = rowsOf(list);
  const card = el("div", { class: "sheet-card glass" }, [
    ...(titled ? [el("div", { class: "sheet-head" }, [el("h2", {}, [label])])] : []),
    now.menu,
  ]);
  // The foot bar: a glass bar under the card holding the one Done that closes the sheet.
  const bar = el("div", { class: "sheet-foot glass" }, [
    el("button", { class: "btn primary", type: "button", "data-close": "" }, [done]),
  ]);
  const dialog = el("dialog", { class: "sheet", "aria-label": label }, [card, bar]);
  if (closed) dialog.addEventListener("close", closed, { once: true });
  // A list longer than the window ends in the middle of a row, so it is seen to go on.
  const fit = () => {
    card.style.maxHeight = "";
    const { top } = card.getBoundingClientRect();
    const rows = now.buttons
      .map((b) => b.getBoundingClientRect())
      .map((r) => ({ top: r.top - top, bottom: r.bottom - top }));
    const at = card.scrollTop ? null : cutAt(card.clientHeight, rows);
    if (at) card.style.maxHeight = `${at}px`;
  };
  addEventListener("resize", fit);
  dialog.addEventListener("close", () => removeEventListener("resize", fit), { once: true });
  openModal(dialog);
  fit();
  return {
    close: () => dialog.close(),
    redraw(items) {
      const old = now;
      const next = rowsOf(items);
      if (next.words.join("\n") === old.words.join("\n")) return;
      const held = old.words[old.buttons.indexOf(/** @type {HTMLElement} */ (document.activeElement))];
      now = next;
      old.menu.replaceWith(next.menu);
      if (held !== undefined) next.buttons[Math.max(0, next.words.indexOf(held))]?.focus();
      fit();
      still = true;
      setTimeout(() => (still = false), STILL_MS);
    },
  };
}
