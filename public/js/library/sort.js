// The sort sheet (design-surfaces.md "Library"): Newest First, Name, Size, Kind, remembered on this device; choosing the one in
// force turns it over. Folders always come first, in natural order.
import { el } from "../core/ui.js";
import { load } from "./nav.js";
import { glyph } from "./row-view.js";
import { closer, sheet } from "./sheet.js";
import { chooseSort, state } from "./state.js";

const CHOICES = /** @type {const} */ ([
  ["updated", "Newest First", "Oldest First"],
  ["name", "Name", "Name, Reversed"],
  ["size", "Size", "Size, Reversed"],
  ["kind", "Kind", "Kind, Reversed"],
]);

export function start() {
  /** @param {HTMLElement | null} opener */
  async function open(opener) {
    /** @type {HTMLDialogElement | null} */
    let dialog = null;
    const choices = CHOICES.map(([key, label, turned]) => {
      const here = state.sort === key;
      const button = el("button", { type: "button", role: "menuitemradio", "aria-checked": String(here) }, [
        glyph("check"),
        here && state.reverse ? turned : label,
      ]);
      button.addEventListener("click", () => {
        dialog?.close();
        chooseSort(key);
        void load();
      });
      return button;
    });
    dialog = await sheet(
      "sort-title",
      [
        el("div", { class: "lib-sheet-head" }, [el("h2", { id: "sort-title", tabindex: "-1" }, ["Sort"]), closer()]),
        el("div", { class: "lib-menu", role: "menu", "aria-labelledby": "sort-title" }, choices),
      ],
      opener,
    );
  }
  return { open };
}
