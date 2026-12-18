// The menu's phone form (core/menu.js is its desktop one): a modal sheet holding the same items as a card, a title card
// above them when the menu is about one thing, and the sheet's foot bar under it with Done and, when given, the one action
// the list gives up. The sheet closes before an item runs.
import { menuKeys, menuNodes, openMenu } from "./menu.js";
import { openModal } from "./modal.js";
import { el } from "./ui.js";

/**
 * A file manager's menu (the Library's, the chooser's) in its layout's form: this sheet on the phone, else menu.js's
 * popover in the file manager's look. Both are drawn by library-menus.css, which the page loads first.
 * @param {boolean} phone
 * @param {{label: string, items: readonly (import("./menu.js").MenuItem | "-")[], done: string,
 *   at?: {x: number, y: number, up?: boolean}, opener?: HTMLElement, titled?: boolean,
 *   foot?: import("./menu.js").MenuItem, closed?: () => void}} o
 */
export const openFileMenu = (phone, { label, items, done, at, opener, titled, foot, closed }) =>
  phone
    ? openSheetMenu({ label, items, done, titled, closed, ...(foot ? { foot } : {}) })
    : openMenu({ label, items, at, opener, look: "fm-menu", closed });

/**
 * @param {object} o
 * @param {string} o.label the sheet's accessible name, and its title card's text
 * @param {readonly (import("./menu.js").MenuItem | "-")[]} o.items
 * @param {string} o.done the foot bar's Done label
 * @param {boolean} [o.titled] shows `label` as a card above the items (a menu about one thing)
 * @param {import("./menu.js").MenuItem} [o.foot] an item that sits by Done instead of in the list
 * @param {() => void} [o.closed] runs once the sheet has closed, however it closed
 * @returns {{close: () => void}}
 */
export function openSheetMenu({ label, items: list, done, titled = false, foot, closed }) {
  const { nodes, buttons, items } = menuNodes(list);
  const menu = el("div", { class: "sheet-menu", role: "menu", "aria-label": label }, nodes);
  const card = el("div", { class: "sheet-card glass" }, [
    ...(titled ? [el("div", { class: "sheet-head" }, [el("h2", {}, [label])])] : []),
    menu,
  ]);
  const extra = foot ? el("button", { class: "btn secondary", type: "button", "data-close": "" }, [foot.label]) : null;
  // The foot bar: a glass bar under the card holding that action and the one Done that closes the sheet.
  const bar = el("div", { class: "sheet-foot glass" }, [
    ...(extra ? [extra] : []),
    el("button", { class: "btn primary", type: "button", "data-close": "" }, [done]),
  ]);
  const dialog = el("dialog", { class: "sheet", "aria-label": label }, [card, bar]);
  for (const [i, button] of buttons.entries())
    button.addEventListener("click", () => {
      dialog.close();
      items[i]?.run();
    });
  extra?.addEventListener("click", () => foot?.run());
  menuKeys(menu, buttons, () => dialog.close());
  if (closed) dialog.addEventListener("close", closed, { once: true });
  openModal(dialog);
  return { close: () => dialog.close() };
}
