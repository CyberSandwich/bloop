// The QR card's fit: how large it is, whether the steps sit beside it or under it, and what gives way when the room is
// short. A slot check on the room the page gives main, as the viewer's pill takes (core/placement.js), never a viewport
// query.
import { qrSize } from "./core/qr.js";
import { dom } from "./screen-state.js";

/** The card: 5 px a module at least (about 5.4 cm: a camera reads it from arm's length), and at most SHARE of main's
 * height and MOST px, on a TV. */
const FLOOR = 205;
const SHARE = 0.6;
const MOST = 720;
/** What gives way, in this order, each on top of the last (screen.css, [data-give]): the spacing, the steps' height, the
 * headers, the panels with the steps' words, the site's step. */
const GIVE = ["space", "steps", "heads", "panels", "site"];

/** Draws one layout and says whether main holds it. */
function holds(/** @type {number} */ size, /** @type {boolean} */ beside) {
  const { main, pane, qrSvg } = dom;
  main.classList.toggle("is-beside", beside);
  for (const side of ["width", "height"]) qrSvg.setAttribute(side, String(size));
  // The text follows the card (screen.css).
  pane.style.setProperty("--qr", `${size}px`);
  const css = getComputedStyle(main);
  const room = main.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
  return pane.offsetHeight <= room && pane.scrollWidth <= pane.clientWidth;
}

/**
 * The largest card this layout holds, a pixel a module down at a time, or 0: not even `least`, the floor (what qrSize makes of it,
 * or a far zoomed-out page would never end), or the steps beside it would be taller than it, so its panel would be
 * uneven around it.
 */
function largest(/** @type {number} */ most, /** @type {number} */ least, /** @type {boolean} */ beside) {
  let size = most;
  while (!holds(size, beside)) {
    if (size <= least) return 0;
    size = qrSize(size - 1, devicePixelRatio);
  }
  return beside && dom.steps.offsetHeight > size + 1 ? 0 : size;
}

/**
 * The first step of GIVE that holds the card, beside or stacked, whichever leaves it larger (a tie goes beside). A window
 * with --qr-share (screen.css, a phone) sets the card by its width: all but the panels gives way before the card does. One
 * too short even for the last keeps the floor and clips the foot (screen.css centers safely). No card, no layout: [data-give] is on main only with one.
 */
export function fitQr() {
  const { main, qrPanel } = dom;
  if (!qrPanel.offsetParent) {
    main.classList.remove("is-beside");
    return main.removeAttribute("data-give");
  }
  const share = Number(getComputedStyle(main).getPropertyValue("--qr-share"));
  const room = Math.min(main.clientHeight * SHARE, share ? main.clientWidth * share : MOST);
  const floor = qrSize(FLOOR, devicePixelRatio);
  const most = qrSize(Math.max(FLOOR, room), devicePixelRatio);
  for (let given = 0; given <= GIVE.length; given++) {
    main.dataset.give = GIVE.slice(0, given).join(" ");
    // under 4: the panels still stand
    const least = share && given < 4 ? most : floor;
    const [beside, under] = [largest(most, least, true), largest(most, least, false)];
    if (!beside && !under && given < GIVE.length) continue;
    holds(Math.max(beside, under) || floor, beside > 0 && beside >= under);
    return;
  }
}
