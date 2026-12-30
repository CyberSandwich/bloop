// The message part: a dead end's tile, title, line and one way on (css/message.css). The page keeps its own heading, line and
// buttons, so its live region and focus stay; this puts the part's tile and tone on their box, or takes them off. The words
// and the face come from the page's copy module (core/copy-*.js). Lazy, asked for before one can show.
import { SUPPORT } from "../shared/errors.js";
import { MESSAGE_ICONS } from "./message-icons.js";
import { el, icon } from "./ui.js";

/** @import {Face} from "../types.js" */

/**
 * @param {HTMLElement} box holds the words' `.msg-face` and the buttons
 * @param {Face | null | undefined} face none: the box is the page's own again
 * @param {HTMLElement} [words] the `.msg-face`, from a page that also stands it elsewhere
 */
export function message(box, face, words = /** @type {HTMLElement} */ (box.querySelector(".msg-face"))) {
  box.classList.toggle("msg", !!face);
  const tile = /** @type {HTMLElement | null} */ (words.querySelector(".msg-tile"));
  const [glyph, tone] = face ?? [];
  box.dataset.tone = tone ?? "";
  if (tile?.dataset.glyph === glyph) return;
  tile?.remove();
  if (glyph)
    words.prepend(
      el("span", { class: "msg-tile", "data-glyph": glyph, "aria-hidden": "true" }, [icon(MESSAGE_ICONS[glyph])]),
    );
}

/** Makes the support address in a line a link, on a page whose device has a mail app. @param {HTMLElement} line @param {string} href */
export function mailLink(line, href) {
  const [before = "", after] = (line.textContent ?? "").split(SUPPORT);
  if (after === undefined || line.childElementCount) return;
  line.replaceChildren(before, el("a", { href }, [SUPPORT]), after);
}
