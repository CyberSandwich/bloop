// What a module's views are built from. Every button of every module is made here, so it gets better in one place;
// `refs` refuses one a module makes itself.
/** @import {IconPart} from "../../types.js" */
import { el, icon } from "../../core/ui.js";

/**
 * @param {string} label also its name for a screen reader, when only the glyph shows
 * @param {() => void} run
 * @param {{kind?: "primary" | "secondary" | "text", glyph?: IconPart[], bare?: boolean}} [look] `bare`: the glyph alone
 */
export function button(label, run, { kind = "secondary", glyph, bare } = {}) {
  const node = el("button", { type: "button", class: `btn ${kind}`, ...(bare && { "aria-label": label }) }, [
    ...(glyph ? [icon(glyph)] : []),
    ...(bare ? [] : [label]),
  ]);
  node.addEventListener("click", run);
  return node;
}

/**
 * A side of a game: its name, its figure and a note, on one card (css/module-box.css `.mod-side`). A player's clock, a
 * team's points and a side at chess are all this. Its marks: `data-wait`, another side is on; `data-run`, its time runs;
 * `data-over`, its time is out.
 * @template {HTMLElement} B
 * @param {B} box the card, a button where it is pressed too
 * @param {HTMLElement} [name] a heading or a field, else plain words
 */
export function side(box, name = el("span")) {
  const figure = el("span", { class: "mod-figure" });
  const note = el("span", { class: "mod-note" });
  box.classList.add("mod-side");
  name.classList.add("mod-name");
  box.replaceChildren(name, figure, note);
  return { box, name, figure, note };
}
