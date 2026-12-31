// What the chooser's rows have besides the Library's (library/list.js calls `dress` on each it draws; css is choose.css's).
/** @import {Item} from "../library/tree.js" */
import { kindTile } from "../core/tiles.js";
import { el } from "../core/ui.js";
import { glyph } from "../library/glyph.js";

/** What stands between the facts of a row's second line (library/columns.js lineTwo). */
const FACT = " · ";

/** An upload's ring holds its kind's glyph until the first of it is sent. @param {Element} box holds the ring @param {Item} it */
export function ringKind(box, it) {
  const kind = kindTile(it).firstChild;
  if (kind) box.querySelector(".fm-conv")?.append(kind);
}

/** @param {HTMLElement} row @param {Item} it */
export function dress(row, it) {
  // A folder may have only some of its files ticked: the tick's box holds a bar for that too (files.css).
  if (it.isFolder) row.querySelector(".fm-box")?.append(glyph("minus"));
  if (it.status === "uploading") ringKind(row, it);
  // Each fact of the second line in a part of its own: whole or not there.
  const line = row.querySelector(".fm-line2:not(.fm-reason)");
  const facts = line?.childElementCount ? [] : (line?.textContent ?? "").split(FACT);
  if (facts.length > 1)
    line?.replaceChildren(...facts.map((fact, i) => el("span", { class: "fm-fact" }, [i ? FACT + fact : fact])));
}
