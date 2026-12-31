// The one anchored menu (WAI-ARIA APG, Menu Button): a popover beside its opener or at a point, placed by measuring the
// room the page gives it, never a viewport width. Arrows, Home and End move between items, a typed letter jumps, Escape
// and Tab close it and return focus to where it was. An item that holds more items opens them beside it: under a resting
// mouse, at a click, or at Right or Enter; Left and Escape go back. A tap outside closes it through dismiss.js. Its phone
// form, a sheet, is menu-sheet.js, built from the same items.
import { afterRelease } from "./dismiss.js";
import { place, placeAtPoint, step, typeahead } from "./menu-keys.js";
import { flyOut } from "./submenu.js";
import { el, icon, isModifier, linger } from "./ui.js";

/**
 * @typedef {object} MenuItem
 * @property {string} label
 * @property {() => void} [run] runs after the menu has closed; an item with `items` has none
 * @property {readonly (MenuItem | "-")[]} [items] what it opens: a menu beside it, or the next sheet on the phone
 * @property {{label: string, icon: import("../types.js").IconPart[]}} [back] with `items`, the row a sheet leads back by
 * @property {import("../types.js").IconPart[]} [icon]
 * @property {import("../types.js").IconPart[]} [glyph] leads the item; `icon` (the tick, a chevron) then trails at its end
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
 * The buttons of a menu, a rule where an item is "-" (a rule beside another, or at an end, is dropped,
 * and all of them where no two items stand together: then they part rows, not groups).
 * @param {readonly (MenuItem | "-")[]} list
 * @returns {{nodes: HTMLElement[], buttons: HTMLElement[], items: MenuItem[]}} `buttons[i]` is for `items[i]`
 */
export function menuNodes(list) {
  const ruled = list.filter(
    (it, i, all) => it !== "-" || ((all[i + 1] ?? "-") !== "-" && all.slice(0, i).some((x) => x !== "-")),
  );
  const items = /** @type {MenuItem[]} */ (ruled.filter((it) => it !== "-"));
  const grouped = ruled.some((it, i) => it !== "-" && (ruled[i + 1] ?? "-") !== "-");
  const kept = grouped ? ruled : items;
  const buttons = items.map((item) =>
    el(
      "button",
      {
        class: `menu-item${item.danger ? " danger" : ""}${item.glyph ? " has-glyph" : ""}`,
        type: "button",
        role: item.checked === undefined ? "menuitem" : item.toggle ? "menuitemcheckbox" : "menuitemradio",
        ...(item.checked === undefined ? {} : { "aria-checked": String(item.checked) }),
        ...(item.disabled ? { "aria-disabled": "true" } : {}),
        ...(item.items ? { "aria-haspopup": "menu", "aria-expanded": "false" } : {}),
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

/** Puts a shown menu where it was measured to go. @param {HTMLElement} menu @param {(size: {w: number, h: number}, slot: {w: number, h: number}) => {left: number, top: number, maxHeight: number}} where */
function put(menu, where) {
  const { width: w, height: h } = menu.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  const at = where({ w, h }, { w: clientWidth, h: clientHeight });
  menu.style.setProperty("--left", `${at.left}px`);
  menu.style.setProperty("--top", `${at.top}px`);
  menu.style.setProperty("--max-h", `${at.maxHeight}px`);
}

/**
 * One list of a menu; an item with `items` opens another beside it (submenu.js).
 * @param {{label: string, items: readonly (MenuItem | "-")[], look: string}} o
 * @param {() => void} close closes the whole menu
 * @param {() => void} [back] closes this list alone, when it is an item's
 */
function level({ label, items: list, look }, close, back) {
  const { nodes, buttons, items } = menuNodes(list);
  const menu = el(
    "div",
    { class: `menu glass glass-pane ${look}`.trim(), role: "menu", popover: "", "aria-label": label },
    nodes,
  );
  const sub = flyOut(
    { menu, buttons, items },
    { draw: (item, shut) => level({ label: item.label, items: item.items ?? [], look }, close, shut), put, back },
  );
  let over = -1;

  // `disabled` may be a getter: a kept menu re-reads it after each run.
  const sync = () => {
    for (const [i, b] of buttons.entries())
      items[i]?.disabled ? b.setAttribute("aria-disabled", "true") : b.removeAttribute("aria-disabled");
  };
  for (const [i, button] of buttons.entries())
    button.addEventListener("click", (e) => {
      const item = items[i];
      if (!item || item.disabled) return;
      // A key's click has no count: only then does the focus go in.
      if (item.items) return sub.open(i, e.detail === 0);
      if (!item.keep) {
        close();
        item.run?.();
        return;
      }
      button.setAttribute("aria-checked", String(button.getAttribute("aria-checked") !== "true"));
      item.run?.();
      sync();
    });

  // The row under the mouse is the one the keys go on from, so one row is marked, never two.
  menu.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    const at = buttons.findIndex((b) => b.contains(/** @type {Node} */ (e.target)));
    if (at === over) return;
    over = at;
    if (at >= 0) buttons[at]?.focus({ preventScroll: true });
    sub.rest(at);
  });
  menu.addEventListener("pointerleave", () => {
    over = -1;
    sub.rest(-1);
  });
  menuKeys(menu, buttons, close);
  return { menu, buttons };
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
export function openMenu({ opener, at: point, label, items, look = "", closed }) {
  const from = opener ?? document.activeElement;
  const gone = new AbortController();
  let restore = false;

  /** @param {boolean} back whether focus returns to where it was */
  const close = (back = true) => {
    restore = back;
    if (menu.matches(":popover-open")) menu.hidePopover();
  };
  const { menu, buttons } = level({ label, items, look }, close);
  // Opened or moved over by a mouse, it rings no row: the wash under the pointer says where it is. A key brings the ring.
  menu.toggleAttribute("data-mouse", !document.documentElement.classList.contains("keyed"));
  menu.addEventListener(
    "pointermove",
    (e) => e.pointerType === "mouse" && menu.toggleAttribute("data-mouse", true),
    true,
  );
  menu.addEventListener("keydown", (e) => isModifier(e) || menu.removeAttribute("data-mouse"), true);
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
  // A window resized under an open menu moves what it opened beside: close it rather than leave it adrift.
  addEventListener("resize", () => close(false), { signal: gone.signal });

  // A modal dialog makes all outside it inert, a popover in the top layer too: the menu of an opener in one, or opened
  // over one, goes inside it. It goes when the dialog does.
  const home =
    (from instanceof Element && from.closest("dialog:modal")) ||
    [...document.querySelectorAll("dialog:modal")].at(-1) ||
    document.body;
  home.append(menu);
  if (home !== document.body)
    home.addEventListener("close", () => menu.matches(":popover-open") && close(false), { signal: gone.signal });
  opener?.setAttribute("aria-haspopup", "menu");
  opener?.setAttribute("aria-expanded", "true");
  // A right click opens on mousedown (Mac); the platform's light dismiss, which script cannot cancel, would close the
  // menu at that press's mouseup. So it shows once the button is up.
  afterRelease(() => {
    if (gone.signal.aborted) return;
    menu.showPopover();
    put(menu, (size, slot) =>
      point ? placeAtPoint(point, size, slot) : place(opener?.getBoundingClientRect() ?? ORIGIN, size, slot),
    );
    (buttons.find((b) => b.getAttribute("aria-checked") === "true") ?? buttons[0])?.focus();
  });
  return { close: () => close() };
}
