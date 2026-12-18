// The one anchored menu (WAI-ARIA APG, Menu Button): a popover beside its opener or at a point, placed by measuring the
// room the page gives it, never a viewport width. Arrows, Home and End move between items, a typed letter jumps, Escape
// and Tab close it and return focus to where it was. A tap outside closes it through dismiss.js. Its phone form, a sheet,
// is menu-sheet.js, built from the same items.
import { afterRelease } from "./dismiss.js";
import { place, placeAtPoint, step, typeahead } from "./menu-keys.js";
import { el, icon, linger } from "./ui.js";

/**
 * @typedef {object} MenuItem
 * @property {string} label
 * @property {() => void} run runs after the menu has closed
 * @property {import("../types.js").IconPart[]} [icon]
 * @property {import("../types.js").IconPart[]} [glyph] leads the item; `icon` (the tick) then trails at its end
 * @property {boolean} [checked] makes the item a radio: the one in force
 * @property {boolean} [toggle] with `checked`, a checkbox instead: each item is on or off by itself
 * @property {boolean} [danger] the rose item (a trash, a delete)
 * @property {boolean} [disabled] stays reachable by key (APG) but does nothing; a getter is re-read after a `keep` run
 * @property {boolean} [keep] with `checked`, a click flips its tick and runs without closing (the popover menu; a sheet closes)
 * @property {string} [feature] its data-feature id
 * @property {string} [key] the shortcut it shows at its end
 * @property {number} [level] shown in place of an icon (a folded folder's depth)
 */

const ORIGIN = { left: 0, right: 0, top: 0, bottom: 0 };

/**
 * The buttons of a menu, a rule where an item is "-" (a rule beside another, or at an end, is dropped).
 * @param {readonly (MenuItem | "-")[]} list
 * @returns {{nodes: HTMLElement[], buttons: HTMLElement[], items: MenuItem[]}} `buttons[i]` is for `items[i]`
 */
export function menuNodes(list) {
  const kept = list.filter((it, i, all) => it !== "-" || (i > 0 && i < all.length - 1 && all[i - 1] !== "-"));
  const items = /** @type {MenuItem[]} */ (kept.filter((it) => it !== "-"));
  const buttons = items.map((item) =>
    el(
      "button",
      {
        class: `menu-item${item.danger ? " danger" : ""}${item.glyph ? " has-glyph" : ""}`,
        type: "button",
        role: item.checked === undefined ? "menuitem" : item.toggle ? "menuitemcheckbox" : "menuitemradio",
        ...(item.checked === undefined ? {} : { "aria-checked": String(item.checked) }),
        ...(item.disabled ? { "aria-disabled": "true" } : {}),
        ...(item.feature ? { "data-feature": item.feature } : {}),
        tabindex: "-1",
      },
      [
        ...(item.glyph ? [icon(item.glyph)] : item.icon ? [icon(item.icon)] : []),
        ...(item.level === undefined
          ? []
          : [el("span", { class: "menu-level", "aria-hidden": "true" }, [String(item.level)])]),
        el("span", {}, [item.label]),
        ...(item.key ? [el("kbd", {}, [item.key])] : []),
        ...(item.glyph && item.icon ? [icon(item.icon)] : []),
      ],
    ),
  );
  let at = 0;
  const nodes = kept.map((it) =>
    it === "-" ? el("hr", { role: "separator" }) : /** @type {HTMLElement} */ (buttons[at++]),
  );
  return { nodes, buttons, items };
}

/**
 * Arrows, Home, End and a typed letter move among the buttons; Escape and Tab close. One handler for a menu in a popover
 * and in a sheet.
 * @param {HTMLElement} menu @param {HTMLElement[]} buttons @param {() => void} close
 */
export function menuKeys(menu, buttons, close) {
  const labels = buttons.map((b) => b.textContent ?? "");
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
}

/**
 * Opens a menu beside `opener`, or at a point. The caller labels it (`label`) and owns what each item does.
 * @param {object} o
 * @param {HTMLElement} [o.opener] a button: it gets aria-haspopup and aria-expanded, the menu opens beside it, focus returns to it
 * @param {{x: number, y: number, up?: boolean}} [o.at] a point (a pointer, a press) to open at instead; `up` ends the menu above it
 * @param {string} o.label the menu's accessible name
 * @param {readonly (MenuItem | "-")[]} o.items
 * @param {string} [o.look] a class the page gives the menu
 * @param {() => void} [o.closed] runs once it has closed
 * @returns {{close: () => void}}
 */
export function openMenu({ opener, at: point, label, items: list, look = "", closed }) {
  const { nodes, buttons, items } = menuNodes(list);
  const menu = el(
    "div",
    { class: `menu glass glass-pane ${look}`.trim(), role: "menu", popover: "", "aria-label": label },
    nodes,
  );
  const from = opener ?? document.activeElement;
  const gone = new AbortController();
  let restore = false;

  /** @param {boolean} back whether focus returns to where it was */
  const close = (back = true) => {
    restore = back;
    if (menu.matches(":popover-open")) menu.hidePopover();
  };
  menu.addEventListener("toggle", (e) => {
    if (/** @type {ToggleEvent} */ (e).newState !== "closed") return;
    gone.abort();
    linger(menu, () => menu.remove());
    opener?.setAttribute("aria-expanded", "false");
    closed?.();
    // toggle fires after the item ran: focus goes back only if that run left it nowhere (Rename's field keeps it).
    const at = document.activeElement;
    const loose = !at || at === document.body || menu.contains(at);
    if (restore && loose && from instanceof HTMLElement && from.isConnected) from.focus();
  });
  // `disabled` may be a getter: a kept menu re-reads it after each run.
  const sync = () => {
    for (const [i, b] of buttons.entries())
      items[i]?.disabled ? b.setAttribute("aria-disabled", "true") : b.removeAttribute("aria-disabled");
  };
  for (const [i, button] of buttons.entries())
    button.addEventListener("click", () => {
      const item = items[i];
      if (!item || item.disabled) return;
      if (!item.keep) {
        close();
        item.run();
        return;
      }
      button.setAttribute("aria-checked", String(button.getAttribute("aria-checked") !== "true"));
      item.run();
      sync();
    });
  menuKeys(menu, buttons, close);
  // A window resized under an open menu moves what it opened beside: close it rather than leave it adrift.
  addEventListener("resize", () => close(false), { signal: gone.signal });

  document.body.append(menu);
  opener?.setAttribute("aria-haspopup", "menu");
  opener?.setAttribute("aria-expanded", "true");
  // A right click opens on mousedown (Mac); the platform's light dismiss, which script cannot cancel, would close the
  // menu at that press's mouseup. So it shows once the button is up.
  afterRelease(() => {
    if (gone.signal.aborted) return;
    menu.showPopover();
    const box = menu.getBoundingClientRect();
    const root = document.documentElement;
    const [size, slot] = [
      { w: box.width, h: box.height },
      { w: root.clientWidth, h: root.clientHeight },
    ];
    const at = point ? placeAtPoint(point, size, slot) : place(opener?.getBoundingClientRect() ?? ORIGIN, size, slot);
    menu.style.setProperty("--left", `${at.left}px`);
    menu.style.setProperty("--top", `${at.top}px`);
    menu.style.setProperty("--max-h", `${at.maxHeight}px`);
    (buttons.find((b) => b.getAttribute("aria-checked") === "true") ?? buttons[0])?.focus();
  });
  return { close: () => close() };
}
