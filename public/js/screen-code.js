// The code to scan and to type: drawing a new one, and copying it or the site's address.
/** @import {CodeView} from "../../src/shared/protocol.ts" */
import { qrCard } from "./core/qr-card.js";
import { setText } from "./core/ui.js";
import { copies } from "./core/ways.js";
import { buttons, dom, s } from "./screen-state.js";
import { format } from "./shared/codes.js";

const qr = qrCard(dom.qrSvg);

/** Spoken form for the QR label: "K 7 M, Q 9 X". @param {string} code */
function spelled(code) {
  const chars = [...code];
  return `${chars.slice(0, 3).join(" ")}, ${chars.slice(3).join(" ")}`;
}

/**
 * The label design.md section 10 requires on the QR image.
 * @param {string} code
 * @param {string} host
 */
const qrLabel = (code, host) =>
  `QR code, scan with your phone, or enter the code ${spelled(code)} at ${host} slash code`;

/** Takes the check of a copy off. */
let uncopied = () => {};

/** No code on the card or beside it: the QR and the typed code always go and come together. */
export function dropCode() {
  s.shown = null;
  setText(dom.typedCode, "");
  dom.qrPanel.classList.add("is-empty");
}

export function drawCode(/** @type {CodeView} */ code) {
  if (code.code === s.shown) return;
  const first = s.shown === null;
  s.shown = code.code;
  // A check beside a code it never copied would lie.
  uncopied();
  const paint = () => {
    // Dropped or replaced while it faded.
    if (s.shown !== code.code) return;
    qr.draw(code.qrUrl, qrLabel(code.code, location.host));
    setText(dom.typedCode, format(code.code));
    dom.main.classList.remove("is-swapping");
  };
  if (first) paint();
  else {
    dom.main.classList.add("is-swapping");
    setTimeout(paint, 150);
  }
}

export function wireCopy() {
  uncopied = copies(
    [
      [buttons.site, () => dom.typedSite.textContent],
      [buttons.copy, () => s.shown && format(s.shown)],
    ],
    dom.polite,
  );
}
