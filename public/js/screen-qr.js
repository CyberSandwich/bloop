// The QR card's fit: how large it is and whether the text sits beside it or under it. A slot check on the room the page
// gives main, as the viewer's pill takes (core/placement.js), never a viewport query.
import { qrSize } from "./core/qr.js";
import { dom } from "./screen-state.js";

/** The card's size, its QR's and the ring's: the card is the QR. */
const sizeQr = (/** @type {number} */ n) => ["width", "height"].map((k) => dom.qrSvg.setAttribute(k, String(n)));

/**
 * The layout from the room each one leaves the QR: beside the text where that holds it as large as stacking would (a
 * tie goes beside), else stacked under the title. Each is measured with the card at 0, inside main's padding; beside,
 * the block is centered, so twice the card's left is the width the text leaves it. No card on the page, no layout. The
 * ring is the card's edge (its radius): its dash starts at the top center and runs clockwise.
 */
export function fitQr() {
  const { main, pane, qrPanel, ringRect } = dom;
  if (!qrPanel.offsetParent) {
    document.body.style.removeProperty("--k");
    return main.classList.remove("is-beside");
  }
  // A large screen is read from further away: past 720 by 900 everything grows with the room, at most twice (screen.css).
  const k = Math.min(2, Math.max(1, Math.min(main.clientWidth / 720, main.clientHeight / 900)));
  document.body.style.setProperty("--k", String(k));
  sizeQr(0);
  main.classList.add("is-beside");
  const side = 2 * qrPanel.offsetLeft;
  main.classList.remove("is-beside");
  const slot = main.clientHeight;
  const room = slot - 2 * parseFloat(getComputedStyle(main).paddingTop);
  // Half the slot, and at least 205 (5 px a module, about 5.4 cm: a camera reads it from arm's length) where it fits.
  const want = Math.max(205, slot / 2);
  const under = Math.min(want, pane.clientWidth, room - pane.offsetHeight);
  const beside = Math.min(want, side, room);
  main.classList.toggle("is-beside", beside >= under);
  // The card never drops below the floor: a window too short for it clips the foot (screen.css centers safely).
  const size = qrSize(Math.max(205, beside, under), devicePixelRatio);
  sizeQr(size);
  pane.style.setProperty("--qr", `${size}px`);
  const r = parseFloat(getComputedStyle(qrPanel).borderTopLeftRadius);
  ringRect.setAttribute("rx", String(r));
  const perimeter = 4 * (size - 2 * r) + 2 * Math.PI * r;
  ringRect.setAttribute("stroke-dashoffset", String((-100 * (size / 2 - r)) / perimeter));
}
