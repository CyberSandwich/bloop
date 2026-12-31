// Present mode: the page's layout (pure black, edge to edge, chrome hidden) which browser full screen then joins, and
// the Stop Presenting control that a pointer or a tap in the upper part of the window brings.
import { show } from "./core/ui.js";

/** How much of the window, from its top, brings Stop Presenting: the pointer there, or a tap, which turns no page. */
const REACH = 0.4;
/** How long it stays after a tap, or once the pointer rests; resting beside it, within NEAR px, it stays. */
const SHOWN_MS = 3000;
const NEAR = 32;
/** What turns the page, on the room screen and in the Large View: a tap there below the reach does only that. */
const TURNS = ".zone, .fm-flip";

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
  let sleep = 0;
  let settle = 0;
  let cursor = 0;
  /** The tap under way brought Stop Presenting: its click turns no page. */
  let spent = false;
  /** @type {HTMLElement | null} */
  let opener = null;

  // A site's player keeps the taps and moves over it to itself: stage.css lays the reach over it.
  view.style.setProperty("--reach", `${100 * REACH}%`);
  const reached = (/** @type {PointerEvent} */ e) => e.clientY <= REACH * innerHeight;
  const aim = (/** @type {boolean} */ on) => view.classList.toggle("is-reach", on);

  function follow(/** @type {PointerEvent} */ e) {
    if (!presenting() || e.pointerType === "touch") return;
    aim(reached(e));
    view.classList.remove("is-idle");
    clearTimeout(settle);
    clearTimeout(cursor);
    settle = setTimeout(() => e.clientY > stops.getBoundingClientRect().bottom + NEAR && aim(false), SHOWN_MS);
    cursor = setTimeout(() => view.classList.add("is-idle"), 2000);
  }

  function awake() {
    view.classList.add("is-awake");
    clearTimeout(sleep);
    sleep = setTimeout(() => view.classList.remove("is-awake"), SHOWN_MS);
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
      aim(false);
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
  view.addEventListener("pointerleave", () => aim(false));
  view.addEventListener("pointerup", (e) => {
    spent = false;
    const at = /** @type {Element} */ (e.target);
    if (dragged() || !presenting() || e.pointerType !== "touch" || stops.contains(at)) return;
    const turns = !!at.closest(TURNS);
    if (turns && !reached(e)) return;
    spent = turns;
    awake();
  });
  view.addEventListener(
    "click",
    (e) => {
      if (spent) e.stopPropagation();
      spent = false;
    },
    true,
  );

  return { present, presenting };
}
