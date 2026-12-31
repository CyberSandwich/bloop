// The message part: a dead end's tile, title, line and one way on (css/message.css). The page keeps its own heading, line and
// buttons, so its live region and focus stay; this puts the part's tile and tone on their box, or takes them off. The words
// and the face come from the page's copy module (core/copy-*.js). Lazy, asked for before one can show.
import { SUPPORT } from "../shared/errors.js";
import { LASTS, supportMail } from "../shared/support.js";
import { MESSAGE_ICONS } from "./message-icons.js";
import { el, icon } from "./ui.js";

/** @import {Face} from "../types.js" */

/**
 * @param {HTMLElement} box holds the words' `.msg-face` and the buttons
 * @param {Face | null | undefined} face none: the box is the page's own again
 * @param {HTMLElement} [words] the `.msg-face`, from a page that also stands it elsewhere; its line is already in it
 * @param {string} [mail] the support mail, already written; "" on the room's screen, which has no mail app
 */
export function message(
  box,
  face,
  words = /** @type {HTMLElement} */ (box.querySelector(".msg-face")),
  mail = face ? written(words) : "",
) {
  box.classList.toggle("msg", !!face);
  // The words are the shared head (css/head.css) as long as the end stands, on a page whose own words are one for good.
  if (words.classList.contains("msg-face")) words.classList.toggle("head", !!face);
  const tile = /** @type {HTMLElement | null} */ (words.querySelector(".thumb[data-glyph]"));
  const [glyph, tone] = face ?? [];
  box.dataset.tone = tone ?? "";
  const lines = glyph && mail ? [...words.querySelectorAll("p")] : [];
  for (const line of lines) mailLink(line, mail);
  helpMails(lines.some((line) => line.textContent === LASTS) ? mail : "");
  if (tile?.dataset.glyph === glyph) return;
  tile?.remove();
  if (glyph)
    words.prepend(
      el("span", { class: "thumb", "data-glyph": glyph, "aria-hidden": "true" }, [icon(MESSAGE_ICONS[glyph])]),
    );
}

/** The support mail about what an end says. @param {HTMLElement} words */
const written = (words) => {
  const said = words.querySelector(":is(h1, h2, .title)")?.textContent ?? "";
  const facts = { Page: location.pathname, State: said, Error: null, Time: new Date().toISOString() };
  return supportMail(said, { ...facts, Browser: navigator.userAgent });
};

/** Help, at the page's top, opens the support mail while the line says so, else the help page. @param {string} mail */
function helpMails(mail) {
  const help = /** @type {HTMLAnchorElement | null} */ (document.getElementById("help"));
  if (!help) return;
  help.href = mail || "/help";
  help.target = mail ? "" : "_blank";
}

/** Makes the support address in a line a link. @param {HTMLElement} line @param {string} href */
function mailLink(line, href) {
  const [before = "", after] = (line.textContent ?? "").split(SUPPORT);
  if (after === undefined || line.childElementCount) return;
  line.replaceChildren(before, el("a", { href }, [SUPPORT]), after);
}
