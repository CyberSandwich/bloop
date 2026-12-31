// The switch of a few sides (switch.css `.tabs`): the side in force is the pressed one, and its fill slides to the next.
// The log-in card presses its own with the card (auth/card.js) and slides the same fill, on the card's clock.
import { glide, timing, tint, tintAt } from "./motion.js";

/**
 * The fill slides from `was` (`tintAt`) to `side` and carries white copies of the words, cut to its shape, so words and
 * ground change at one edge at every moment. The copies move against the fill on the same clock, so they stand still.
 * @param {HTMLElement} tabs @param {HTMLElement | null} side @param {import("./motion.js").Place | null | undefined} was
 * @param {KeyframeAnimationOptions} clock
 */
export function slideFill(tabs, side, was, clock) {
  tint(side, was, tabs, "", clock);
  const fill = tabs.querySelector(":scope > .fm-cur-glide");
  if (!fill || !side || !was) return;
  const to = side.getBoundingClientRect();
  const words = document.createElement("span");
  words.inert = true;
  words.setAttribute("aria-hidden", "true");
  for (const tab of tabs.querySelectorAll(":scope > .tab")) {
    const at = tab.getBoundingClientRect();
    const copy = /** @type {HTMLElement} */ (tab.cloneNode(true));
    for (const name of ["id", "data-feature", "aria-pressed"]) copy.removeAttribute(name);
    copy.classList.remove("is-arriving");
    const place = { left: at.left - to.left, top: at.top - to.top, width: at.width, height: at.height };
    for (const [p, v] of Object.entries(place)) copy.style.setProperty(p, `${v}px`);
    words.append(copy);
  }
  fill.append(words);
  glide(words, to, was, false, clock);
}

/** Presses `side`, the fill sliding to it from where it is. @param {HTMLElement} tabs @param {HTMLElement} side */
export function press(tabs, side) {
  if (side.getAttribute("aria-pressed") === "true") return;
  const was = tintAt(tabs, tabs.querySelector('[aria-pressed="true"]'));
  for (const b of tabs.querySelectorAll(":scope > .tab")) b.setAttribute("aria-pressed", String(b === side));
  slideFill(tabs, side, was, timing("--dur-morph", "--ease-morph"));
}
