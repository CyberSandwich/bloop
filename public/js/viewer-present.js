// Present mode: the page's layout (pure black, edge to edge, chrome hidden) which browser full screen then joins, and
// the Stop Presenting control that appears near the top edge or on a tap.
import { still } from "./core/still.js";
import { show } from "./core/ui.js";

// Stop Presenting: opacity follows the pointer's distance from the top (0 beyond BAND + RAMP, 1 within BAND), a click
// from half; a touch tap shows it for 3 s.
const BAND = 64;
const RAMP = 96;

/**
 * @param {object} parts
 * @param {HTMLElement} parts.view @param {HTMLElement} parts.frame
 * @param {HTMLElement} parts.stops the pill at the top @param {HTMLElement} parts.stop its Stop Presenting
 * @param {(on: boolean) => void} parts.ask what Escape, full screen's exit and Stop ask of the viewer
 * @param {() => boolean} parts.parked
 * @param {() => void} parts.hide
 * @param {() => boolean} parts.dragged a swipe is under way
 */
export function createPresenter({ view, frame, stops, stop, ask, parked, hide, dragged }) {
  const body = document.body;
  const presenting = () => body.classList.contains("is-presenting");
  let band = BAND;
  let frameAsked = 0;
  let sleep = 0;
  let settle = 0;
  let cursor = 0;
  /** @type {HTMLElement | null} */
  let opener = null;

  /** @param {number} y the pointer's distance from the window's top; Infinity when it is away */
  function aim(y) {
    const o = still() ? Number(y <= band) : Math.min(1, Math.max(0, (band + RAMP - y) / RAMP));
    view.style.setProperty("--stop-o", String(o));
    view.classList.toggle("is-reach", o >= 0.5);
  }

  function follow(/** @type {PointerEvent} */ e) {
    if (!presenting() || e.pointerType === "touch") return;
    const y = e.clientY;
    cancelAnimationFrame(frameAsked);
    frameAsked = requestAnimationFrame(() => aim(y));
    view.classList.remove("is-idle");
    clearTimeout(settle);
    clearTimeout(cursor);
    settle = setTimeout(() => y > band && aim(Number.POSITIVE_INFINITY), 1000);
    cursor = setTimeout(() => view.classList.add("is-idle"), 2000);
  }

  /** Stop Presenting shows for 3 s after a tap. */
  function awake() {
    view.classList.add("is-awake");
    clearTimeout(sleep);
    sleep = setTimeout(() => view.classList.remove("is-awake"), 3000);
  }

  /** The one way in and out of presenting: the page's layout, which browser full screen then joins. */
  function present(/** @type {boolean} */ on, told = false) {
    if (on === presenting()) return;
    if (on) opener = /** @type {HTMLElement | null} */ (document.activeElement);
    body.classList.toggle("is-presenting", on);
    show(stops, on);
    // Focus follows the layout, and on a video so Space plays it; not for the phone's command (focus-visible would pin
    // Stop over the slide).
    if (!on) opener?.focus?.({ preventScroll: true });
    // Not the last video still fading out.
    else if (!told) {
      const video = /** @type {HTMLVideoElement | null} */ (frame.querySelector("video:not([inert])"));
      (video ?? stop).focus?.({ preventScroll: true });
    }
    if (on) {
      band = Math.max(BAND, stops.offsetHeight + 32);
      // A Stop that lands before the browser grants it must still leave full screen.
      if (document.fullscreenEnabled)
        view
          .requestFullscreen()
          .then(() => {
            if (!presenting()) return document.exitFullscreen();
          })
          .catch(() => {});
    } else {
      clearTimeout(sleep);
      clearTimeout(settle);
      clearTimeout(cursor);
      view.classList.remove("is-awake", "is-idle");
      aim(Number.POSITIVE_INFINITY);
      if (document.fullscreenElement === view) document.exitFullscreen().catch(() => {});
      if (parked()) hide();
    }
  }

  // Leaving full screen ends presenting; a held stage then hides.
  document.addEventListener("fullscreenchange", () => {
    if (document.fullscreenElement) return;
    if (presenting()) ask(false);
    if (parked()) hide();
  });
  stop.addEventListener("click", () => ask(false));
  view.addEventListener("pointermove", follow);
  view.addEventListener("pointerleave", () => presenting() && aim(Number.POSITIVE_INFINITY));
  view.addEventListener("pointerup", (e) => {
    if (
      !dragged() &&
      presenting() &&
      e.pointerType === "touch" &&
      !(/** @type {Element} */ (e.target).closest?.("#prev, #next, #stops"))
    )
      awake();
  });

  return { present, presenting };
}
