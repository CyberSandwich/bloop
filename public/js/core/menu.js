// The one anchored menu (WAI-ARIA APG, Menu Button): a popover beside its opener, placed by measuring the opener and the
// room the page gives it, never a viewport width. Arrows, Home and End move between items, a typed letter jumps, Escape
// and Tab close it and return focus to the opener. A tap outside closes it through dismiss.js.
import "./dismiss.js";
import { place, step, typeahead } from "./menu-keys.js";
import { el, icon } from "./ui.js";

/**
 * @typedef {object} MenuItem
 * @property {string} label
 * @property {() => void} run runs after the menu has closed
 * @property {import("../types.js").IconPart[]} [icon]
 * @property {boolean} [checked] makes the item a radio: the one in force
 * @property {boolean} [danger] the rose item (a trash, a delete)
 * @property {boolean} [disabled] stays reachable by key (APG) but does nothing
 * @property {string} [feature] its data-feature id
 */

/**
 * Opens a menu beside `opener`. The caller labels it (`label`) and owns what each item does.
 * @public until the library's sort menu and the room screen take it
 * @param {object} o
 * @param {HTMLElement} o.opener a button; it gets aria-haspopup and aria-expanded
 * @param {string} o.label the menu's accessible name
 * @param {readonly MenuItem[]} o.items
 * @returns {{close: () => void}}
 */
export function openMenu({ opener, label, items }) {
  const buttons = items.map((item) =>
    el(
      "button",
      {
        class: `menu-item${item.danger ? " danger" : ""}`,
        type: "button",
        role: item.checked === undefined ? "menuitem" : "menuitemradio",
        ...(item.checked === undefined ? {} : { "aria-checked": String(item.checked) }),
        ...(item.disabled ? { "aria-disabled": "true" } : {}),
        ...(item.feature ? { "data-feature": item.feature } : {}),
        tabindex: "-1",
      },
      [...(item.icon ? [icon(item.icon)] : []), el("span", {}, [item.label])],
    ),
  );
  const menu = el("div", { class: "menu glass glass-pane", role: "menu", popover: "", "aria-label": label }, buttons);
  const labels = buttons.map((b) => b.textContent ?? "");
  const gone = new AbortController();
  let restore = false;

  /** @param {boolean} back whether focus returns to the opener */
  const close = (back = true) => {
    restore = back;
    if (menu.matches(":popover-open")) menu.hidePopover();
  };
  menu.addEventListener("toggle", (e) => {
    if (/** @type {ToggleEvent} */ (e).newState !== "closed") return;
    gone.abort();
    menu.remove();
    opener.setAttribute("aria-expanded", "false");
    if (restore && opener.isConnected) opener.focus();
  });
  for (const [i, button] of buttons.entries())
    button.addEventListener("click", () => {
      if (items[i]?.disabled) return;
      close();
      items[i]?.run();
    });
  menu.addEventListener("keydown", (e) => {
    const at = buttons.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      return close();
    }
    const to = step(e.key, at, buttons.length);
    const typed = e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey;
    const next = to ?? (typed ? typeahead(e.key, at, labels) : -1);
    if (next < 0) return;
    e.preventDefault();
    buttons[next]?.focus();
  });
  // A window resized under an open menu moves its opener: close it rather than leave it adrift.
  addEventListener("resize", () => close(false), { signal: gone.signal });

  document.body.append(menu);
  opener.setAttribute("aria-haspopup", "menu");
  opener.setAttribute("aria-expanded", "true");
  menu.showPopover();
  const anchor = opener.getBoundingClientRect();
  const box = menu.getBoundingClientRect();
  const root = document.documentElement;
  const at = place(anchor, { w: box.width, h: box.height }, { w: root.clientWidth, h: root.clientHeight });
  menu.style.setProperty("--left", `${at.left}px`);
  menu.style.setProperty("--top", `${at.top}px`);
  menu.style.setProperty("--max-h", `${at.maxHeight}px`);
  (buttons.find((b) => b.getAttribute("aria-checked") === "true") ?? buttons[0])?.focus();
  return { close: () => close() };
}
