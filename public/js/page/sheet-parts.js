// What the menus and sheets of a public page are made of (/page, the library's Share, an admin's look), apart from parts.js so
// that a page draws without them.
import { PAGE as T } from "../core/copy-page.js";
import { ICONS } from "../core/icons.js";
import { openFileMenu } from "../core/menu-sheet.js";
import { el, icon } from "../core/ui.js";
import { CHROME_ICONS } from "../library/chrome-icons.js";
import { MENU_ICONS } from "../library/menu-icons.js";

export const I = {
  ...ICONS,
  ...CHROME_ICONS,
  ...MENU_ICONS,
  eye: /** @type {import("../types.js").IconPart[]} */ ([
    "M2.062 12.348a1 1 0 0 1 0-.696 10.750 10.750 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.750 10.750 0 0 1-19.876 0",
    ["circle", { cx: "12", cy: "12", r: "3" }],
  ]),
  lock: /** @type {import("../types.js").IconPart[]} */ ([
    ["rect", { width: "18", height: "11", x: "3", y: "11", rx: "2" }],
    "M7 11V7a5 5 0 0 1 10 0v4",
  ]),
  up: ["m5 12 7-7 7 7", "M12 19V5"],
  down: ["M12 5v14", "m19 12-7 7-7-7"],
};

/** A field under its own words, which stay while it is filled in. @param {string} words @param {Element} field */
export const labeled = (words, field) => el("label", { class: "labeled" }, [el("span", {}, [words]), field]);

/** @param {HTMLElement} opener @param {string} label @param {readonly (import("../core/menu.js").MenuItem | "-")[]} items */
export function menu(opener, label, items) {
  const r = opener.getBoundingClientRect();
  const phone = matchMedia("(max-width: 719.98px)").matches;
  openFileMenu(phone, { label, items, done: T.done, titled: true, at: { x: r.left, y: r.bottom + 4 }, opener });
}

/** What a name is, or what is missing: an icon and a sentence. @param {string} text @param {boolean} [good] */
export const verdict = (text, good = false) => [
  icon(good ? I["circle-check"] : I["triangle-alert"]),
  el("span", {}, [text]),
];
