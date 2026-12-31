// The one outside-tap dismiss for every popover (design.md section 6, Overlays), loaded by a page once one can open:
// from then on a tap outside an open popover only closes it, its pointer events and click reaching nothing else. The
// platform's light dismiss closes a popover but lets the tap's click land on whatever lies under it. A module runs once,
// so however often a page imports it, it listens once.

/**
 * A click this soon after the closing tap's pointerup, before the next pointerdown, is that tap's: iOS can send it
 * after a late touchend.
 */
const QUIET_MS = 350;
/** @type {HTMLElement | undefined} the popover the tap under way closes */
let shut;
let quiet = 0;
const eat = (/** @type {Event} */ e) => {
  e.preventDefault();
  e.stopImmediatePropagation();
};
addEventListener(
  "pointerdown",
  (e) => {
    const t = /** @type {Element} */ (e.target);
    const open = /** @type {HTMLElement[]} */ ([...document.querySelectorAll(":popover-open:not([popover=manual])")]);
    quiet = 0;
    held = e.pointerType === "mouse";
    // A tap in any open popover is that one's; its own invoker toggles it, so a tap there is no dismiss either.
    shut = open.some((p) => p.contains(t)) ? undefined : open.find((p) => !t.closest(`[popovertarget="${p.id}"]`));
    if (shut) eat(e);
  },
  true,
);
addEventListener(
  "pointerup",
  (e) => {
    if (!shut) return;
    eat(e);
    if (shut.matches(":popover-open")) shut.hidePopover();
    shut = undefined;
    quiet = e.timeStamp + QUIET_MS;
    // Eaten here, it does not reach the listener below: a right click over an open menu closes that and opens its own.
    release();
  },
  true,
);
addEventListener("click", (e) => e.timeStamp < quiet && eat(e), true);

/** @type {(() => void)[]} */
let waiting = [];
let held = false;
const release = () => {
  held = false;
  const run = waiting;
  waiting = [];
  // After the platform's own pointerup handling (its light dismiss) has run.
  if (run.length) setTimeout(() => run.forEach((f) => void f()));
};
addEventListener("pointerup", release, true);
addEventListener("pointercancel", release, true);

/**
 * Runs `fn` now, or once the mouse button held down is up. A popover shown while the button is down (a right click on
 * Mac, which fires contextmenu on mousedown) is closed by that button's pointerup: light dismiss cannot be canceled.
 * @param {() => void} fn
 */
export function afterRelease(fn) {
  if (held) waiting.push(fn);
  else fn();
}
