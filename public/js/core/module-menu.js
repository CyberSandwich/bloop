// The icon of each row in a module's menu, and the red of one that destroys. A module's button names its own icon in
// `data-icon` and marks itself `data-danger`; the menu that lists the button asks here.
import { CHROME_ICONS } from "../library/chrome-icons.js";
import { MENU_ICONS } from "../library/menu-icons.js";
import { ICONS } from "./icons.js";
import { MODULE_ICONS } from "./module-glyphs.js";

export const MODULE_MENU_ICONS = {
  undo: CHROME_ICONS["undo-2"],
  save: CHROME_ICONS["folder-input"],
  reset: MENU_ICONS["rotate-ccw"],
  again: CHROME_ICONS["redo-2"],
  add: ICONS.plus,
  edit: MENU_ICONS.pencil,
  delete: CHROME_ICONS["trash-2"],
  several: CHROME_ICONS["square-check"],
  chart: MODULE_ICONS.poll,
  copy: MENU_ICONS.copy,
  draw: MENU_ICONS["square-minus"],
  resign: ICONS.x,
  turn: MENU_ICONS["arrow-up-down"],
  bell: CHROME_ICONS.clock,
  code: CHROME_ICONS["qr-code"],
  seats: CHROME_ICONS["user-round"],
  end: ICONS["circle-x"],
};

/** @param {HTMLElement} button a module's own @returns {{icon: import("../types.js").IconPart[], danger: boolean}} */
export const menuLook = ({ dataset }) => ({
  icon: MODULE_MENU_ICONS[/** @type {keyof typeof MODULE_MENU_ICONS} */ (dataset.icon)] ?? MODULE_ICONS.module,
  danger: dataset.danger === "true",
});
