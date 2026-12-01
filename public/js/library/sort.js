// The sort sheet (design-surfaces.md "Library"): Newest First, Name, Size, Kind, remembered on this device; choosing the one in
// force turns it over. Folders always come first, in natural order.
import { el } from "../core/ui.js";

const CHOICES = /** @type {const} */ ([
  ["updated", "Newest First", "Oldest First"],
  ["name", "Name", "Name, Reversed"],
  ["size", "Size", "Size, Reversed"],
  ["kind", "Kind", "Kind, Reversed"],
]);

/** @param {any} page the page object library.js passes */
export function start(page) {
  /** @param {HTMLElement | null} opener */
  async function open(opener) {
    /** @type {HTMLDialogElement | null} */
    let dialog = null;
    const choices = CHOICES.map(([key, label, turned]) => {
      const here = page.sort === key;
      const button = el("button", { type: "button", role: "menuitemradio", "aria-checked": String(here) }, [
        page.glyph("check"),
        here && page.reverse ? turned : label,
      ]);
      button.addEventListener("click", () => {
        dialog?.close();
        page.sort = key;
        void page.load();
      });
      return button;
    });
    dialog = await page.sheet(
      "sort-title",
      [
        el("div", { class: "lib-sheet-head" }, [
          el("h2", { id: "sort-title", tabindex: "-1" }, ["Sort"]),
          page.closer(),
        ]),
        el("div", { class: "lib-menu", role: "menu", "aria-labelledby": "sort-title" }, choices),
      ],
      opener,
    );
  }
  return { open };
}
