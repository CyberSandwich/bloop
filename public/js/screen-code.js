// The typed code and its countdown: drawing a new code, copying it or the site's address, and the bar that runs down
// the code's life.
/** @import {CodeView} from "../../src/shared/protocol.ts" */
import { qrMatrix, qrPath } from "./core/qr.js";
import { CODE_GRACE_MS, CODE_TTL_MS } from "./core/timing.js";
import { setText } from "./core/ui.js";
import { after, buttons, cancel, dom, s, serverNow } from "./screen-state.js";
import { format } from "./shared/codes.js";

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

function uncopied() {
  for (const b of [buttons.site, buttons.copy]) b.classList.remove("is-copied");
  setText(dom.polite, "");
}

/** The bar's fill is the share of the code's life left; the transition glides between the 1 s steps. */
export function updateCount() {
  const from = (s.view?.code?.expiresAt ?? 0) - CODE_TTL_MS;
  const left = 100 - 100 * Math.min(1, Math.max(0, (serverNow() - from) / (CODE_TTL_MS - CODE_GRACE_MS)));
  dom.count.style.setProperty("--left", String(left));
}

/** No code on the card: the one it held cannot be claimed any more. */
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
  cancel("copied");
  uncopied();
  const paint = () => {
    // Dropped or replaced while it faded.
    if (s.shown !== code.code) return;
    dom.qrPathEl.setAttribute("d", qrPath(qrMatrix(code.qrUrl)));
    dom.qrSvg.setAttribute("aria-label", qrLabel(code.code, location.host));
    setText(dom.typedCode, format(code.code));
    dom.count.classList.add("snap");
    updateCount();
    void dom.count.getBoundingClientRect();
    dom.count.classList.remove("snap");
    dom.qrPanel.classList.remove("is-swapping");
  };
  if (first) paint();
  else {
    dom.qrPanel.classList.add("is-swapping");
    setTimeout(paint, 150);
  }
}

/** The two copy buttons, the site's address and the code: to the clipboard, a check beside it for 1.5 s. */
export function wireCopy() {
  const copies = (/** @type {HTMLElement} */ button, /** @type {() => string | null} */ text) =>
    button.addEventListener("click", () => {
      const words = text();
      if (!words) return;
      navigator.clipboard?.writeText(words).then(
        () => {
          uncopied();
          button.classList.add("is-copied");
          setText(dom.polite, "Copied");
          after("copied", 1500, uncopied);
        },
        () => {},
      );
    });
  copies(buttons.site, () => dom.typedSite.textContent);
  copies(buttons.copy, () => s.shown && format(s.shown));
}
