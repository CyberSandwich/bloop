// The search field: the sidebar's, the one pulled down above the list, and that of Settings and Admin.
import { F } from "../core/copy-library.js";
import { el } from "../core/ui.js";
import { CHROME_ICONS } from "./chrome-icons.js";
import { GLYPHS, glyphsOf } from "./glyph.js";

const glyph = glyphsOf({ ...GLYPHS, ...CHROME_ICONS });

export const searchField = () =>
  el("label", { class: "fm-search" }, [
    glyph("search"),
    el("input", { type: "search", "data-q": "", placeholder: F.search, "aria-label": F.search }),
    el(
      "button",
      { type: "button", class: "fm-clear", "data-act": "clear-q", "aria-label": F.clearSearch, title: F.clearSearch },
      [glyph("x")],
    ),
  ]);
