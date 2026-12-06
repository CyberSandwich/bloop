// Where the viewer's controls sit: the pill under, beside or over the item, or the column under the rail, glided from
// where it was drawn; the slide's tap zones; the Tap for Sound badge's fit; the page count's segment of the pill.
import { halves, placeControls } from "./core/demo.js";
import { show } from "./core/ui.js";
import { STAGED } from "./viewer-media.js";

/** The --ease-out token, for the pill's glide. */
const easeOut = () => getComputedStyle(document.documentElement).getPropertyValue("--ease-out").trim();

/**
 * @param {object} parts
 * @param {HTMLElement} parts.view @param {HTMLElement} parts.frame @param {HTMLElement} parts.pill
 * @param {HTMLElement} parts.pane @param {HTMLElement} parts.side @param {HTMLElement} parts.end
 * @param {HTMLElement} parts.dots @param {HTMLElement} parts.tapSound
 * @param {HTMLButtonElement} parts.prev @param {HTMLButtonElement} parts.next
 * @param {() => boolean} parts.presenting
 * @param {MediaQueryList} parts.reduced
 */
export function createPlacement({
  view,
  frame,
  pill,
  pane,
  side,
  end,
  dots,
  tapSound,
  prev,
  next,
  presenting,
  reduced,
}) {
  // Placement is `placeControls` (core/demo.js), applied and glided here. Offsets, not client rects: the swap scales the img.
  let lastPlace = "";
  /** @type {DOMRect | null} where the controls were last drawn */
  let drawn = null;
  let drawnIn = 0;
  /** Where the page count's segment is going: shown, or collapsing and then hidden (setDots). */
  let dotsOn = !dots.hidden;

  /** The badge shows its label where the label fits the clip, else the glyph alone (its accessible name stays). */
  const fitSound = () => {
    const clip = /** @type {HTMLElement | null} */ (frame.querySelector(STAGED));
    if (!clip || tapSound.hidden) return;
    tapSound.classList.remove("is-icon");
    tapSound.classList.toggle("is-icon", tapSound.offsetWidth > clip.offsetWidth - 16);
  };

  const fit = () => {
    const win = innerWidth * 1e5 + innerHeight;
    const resized = drawnIn > 0 && drawnIn !== win;
    const running = pill.getAnimations?.() ?? [];
    const from = running.length ? pill.getBoundingClientRect() : (drawn ?? pill.getBoundingClientRect());
    // A glide ends where it is drawn and the next starts there: none is ever detached and put back mid-flight.
    for (const a of running) a.cancel();
    /** @type {any} a slide, a photo's canvas, a video, or their loader */
    const img = frame.querySelector(STAGED) ?? frame.querySelector(".stand-in:not([inert])");
    const item = frame.classList.contains("is-scroll") ? null : (img ?? frame.firstElementChild);
    const css = getComputedStyle(view);
    const inset = parseFloat(css.getPropertyValue("--inset"));
    const pillH = parseFloat(css.getPropertyValue("--pill"));
    const stackW = parseFloat(css.getPropertyValue("--stack"));
    // A photo, a video or their loader: the --ratio paint() sets, 3 : 2 until known.
    const ratio = !img
      ? 0
      : img.naturalWidth
        ? img.naturalWidth / img.naturalHeight
        : parseFloat(img.style.getPropertyValue("--ratio")) || 1.5;
    const stage = { w: view.offsetWidth, h: view.offsetHeight };
    const w = Math.min(stage.w, stage.h * ratio);
    // The column's height is read with it on.
    pane.classList.toggle("is-stacked", true);
    const stackH = pill.offsetHeight;
    // A rail where app.css draws the list beside the stage; the phone's sheet is not one, and below the rail's width the
    // list is not drawn at all.
    const listed = !side.hidden && side.getClientRects().length > 0 && !side.matches(":popover-open");
    // The list's full height, not its box: on the rail its cap reserves the stack, so the box would always fit.
    const railFits =
      listed &&
      side.getBoundingClientRect().top + side.scrollHeight + inset + stackH <= end.getBoundingClientRect().bottom;
    let place = /** @type {"under" | "right" | "rail" | "float"} */ (item ? "under" : "float");
    if (ratio && listed)
      place = placeControls({ w, h: w / ratio }, stage, {
        pill: pillH,
        stackW,
        stackH,
        inset,
        rail: railFits,
      });
    pane.classList.toggle("is-stacked", place === "right" || place === "rail");
    pane.classList.toggle("is-under", place === "under");
    // A list that grows while the stack is on the rail scrolls above it (app.css, the rail's .side cap).
    if (place === "rail") side.style.setProperty("--reserve", `${stackH}px`);
    else side.style.removeProperty("--reserve");
    if (place === "right") {
      pill.style.top = `${view.offsetTop + stage.h - stackH}px`;
      pill.style.left = `${view.offsetLeft + stage.w - stackW}px`;
    } else if (place === "rail") {
      const [s, o] = [side.getBoundingClientRect(), pane.getBoundingClientRect()];
      pill.style.top = `${end.getBoundingClientRect().bottom - stackH - o.top}px`;
      pill.style.left = `${s.right - o.left - stackW}px`;
    } else {
      pill.style.top = `${view.offsetTop + (place === "under" && item instanceof HTMLElement ? item.offsetTop + item.offsetHeight + inset : stage.h - inset - pill.offsetHeight)}px`;
      pill.style.left = "";
    }
    const now = pill.getBoundingClientRect();
    drawn = now;
    drawnIn = win;
    const was = lastPlace;
    lastPlace = place;
    // Only a change of place glides, or a glide cut short goes on (FLIP: from where they were drawn). A new item in the
    // same place moves it in the same frame as the stage, and its width changes by the page count alone (setDots), so
    // its center holds. The glide is `transform`, never `translate`: app.css's centering is never animated, so a glide
    // can never be what leaves the pill off center or drawn away from where it takes a click.
    if (
      !resized &&
      was &&
      (was !== place || running.length) &&
      /** @type {const} */ (["left", "top", "width", "height"]).some((k) => Math.abs(from[k] - now[k]) >= 1) &&
      from.width &&
      !presenting() &&
      !reduced.matches
    )
      pill.animate(
        [
          {
            transform: `translate(${from.left - now.left}px,${from.top - now.top}px) scale(${from.width / now.width},${from.height / now.height})`,
            transformOrigin: "0 0",
          },
          { transform: "none", transformOrigin: "0 0" },
        ],
        { duration: 300, easing: easeOut() },
      );
    if (!img) return;
    fitSound();
    const box = {
      left: img.offsetLeft,
      top: img.offsetTop,
      width: img.offsetWidth,
      height: img.offsetHeight,
    };
    for (const [i, part] of halves(box).entries()) {
      const zone = i ? next : prev;
      zone.style.left = `${part.left}px`;
      zone.style.top = `${part.top}px`;
      zone.style.width = `${part.width}px`;
      zone.style.height = `${part.height}px`;
    }
  };
  const sized = new ResizeObserver(fit);
  // The entry slides the pane 12 px, which the list does not share.
  pane.addEventListener("animationend", fit);
  // The ratio, so the place, is known once the image has loaded.
  frame.addEventListener("load", fit, true);

  /**
   * The page count comes and goes as one segment of the pill: its width, padding and the gap after it, with its
   * opacity, so the pill keeps its center and Present and Download slide. At once while presenting, stacked or under
   * reduced motion. @param {boolean} on
   */
  function setDots(on, now = false) {
    const running = dots.getAnimations?.() ?? [];
    const instant = now || reduced.matches || presenting() || pane.classList.contains("is-stacked");
    // Every scroll repaints: the same target leaves a running segment alone, or the width would restart from 0.
    if (on === dotsOn && !(instant && running.length)) return;
    dotsOn = on;
    const [flight] = running;
    if (flight && !instant && running.length === 1) {
      flight.onfinish = on ? null : () => show(dots, false);
      return flight.reverse();
    }
    for (const a of running) a.cancel();
    show(dots, true);
    if (instant) return show(dots, on);
    const css = getComputedStyle(dots);
    const full = {
      width: `${dots.offsetWidth}px`,
      opacity: 1,
      paddingInline: css.paddingInline,
      marginRight: "0px",
    };
    const none = {
      width: "0px",
      opacity: 0,
      paddingInline: "0px",
      marginRight: `-${getComputedStyle(pill).columnGap}`,
    };
    const a = dots.animate(on ? [none, full] : [full, none], {
      duration: 300,
      easing: easeOut(),
    });
    if (!on) a.onfinish = () => show(dots, false);
  }

  return {
    fit,
    fitSound,
    setDots,
    /** The boxes whose size sets the place: the item, the stage, the pill, the list, the bar's End. @param {(Element | null | undefined)[]} boxes */
    watch(boxes) {
      sized.disconnect();
      for (const box of boxes) if (box) sized.observe(box);
    },
    /** A session's end: the next item's controls appear where they are, with no glide from the last one. */
    reset() {
      drawn = null;
      lastPlace = "";
    },
  };
}
