// A card's head (head.css): an icon tile, a title and one line. A page hands in its own, so its heading, its focus and
// what a screen reader follows stay where they are; without one a new head is made, for what comes and goes.
import { el, icon, setText } from "./ui.js";

/**
 * @param {{mark: import("../types.js").IconPart[], title: string, line: string, tone?: string}} says
 * @param {HTMLElement} [into] a head with its tile, its heading and its line, in that order
 * @returns {HTMLElement}
 */
export function headOf({ mark, title, line, tone }, into) {
  const head =
    into ??
    el("div", { class: "head" }, [el("span", { class: "thumb", "aria-hidden": "true" }), el("strong"), el("p")]);
  const [tile, heading, text] = /** @type {HTMLCollectionOf<HTMLElement>} */ (head.children);
  tile?.replaceChildren(icon(mark));
  if (heading) setText(heading, title);
  if (text) setText(text, line);
  if (tone) head.dataset.tone = tone;
  return head;
}
