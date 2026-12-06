// The sort menu (design-surfaces.md "Library"): Newest First, Name, Size, Kind, remembered on this device; choosing the one in
// force turns it over. Folders always come first, in natural order.
import { ICONS } from "../core/icons.js";
import { openMenu } from "../core/menu.js";
import { load } from "./nav.js";
import { chooseSort, state } from "./state.js";

const CHOICES = /** @type {const} */ ([
  ["updated", "Newest First", "Oldest First"],
  ["name", "Name", "Name, Reversed"],
  ["size", "Size", "Size, Reversed"],
  ["kind", "Kind", "Kind, Reversed"],
]);

export function start() {
  /** @param {HTMLElement} opener */
  function open(opener) {
    openMenu({
      opener,
      label: "Sort",
      items: CHOICES.map(([key, label, turned]) => {
        const here = state.sort === key;
        return {
          label: here && state.reverse ? turned : label,
          icon: ICONS.check,
          checked: here,
          run: () => {
            chooseSort(key);
            void load();
          },
        };
      }),
    });
  }
  return { open };
}
