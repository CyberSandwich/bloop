// What of the viewer's layout only a measure can say (viewer.css lays out the rest): the slide's tap zones, the Tap for
// Sound badge's fit, and the page count's segment of the controls as it comes and goes.
import { ms, still, token } from "./core/still.js";
import { show } from "./core/ui.js";
import { STAGED } from "./viewer-media.js";

/** The tap zones: the slide box's halves. @param {{left: number, top: number, width: number, height: number}} box */
const halves = (box) => [
  { ...box, width: box.width / 2 },
  { ...box, left: box.left + box.width / 2, width: box.width / 2 },
];

/**
 * @param {object} parts
 * @param {HTMLElement} parts.frame @param {HTMLElement} parts.pill @param {HTMLElement} parts.dots
 * @param {HTMLElement} parts.tapSound @param {HTMLButtonElement} parts.prev @param {HTMLButtonElement} parts.next
 * @param {() => boolean} parts.presenting
 */
export function createPlacement({ frame, pill, dots, tapSound, prev, next, presenting }) {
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
    const img = /** @type {HTMLElement | null} */ (frame.querySelector(STAGED));
    if (!img) return;
    fitSound();
    // Offsets, not client rects: a swap scales the item.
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
  // The ratio, so the box, is known once the image has loaded.
  frame.addEventListener("load", fit, true);

  /**
   * The page count comes and goes as one segment of the controls: its width, padding and the gap after it, with its
   * opacity, so Present and Download slide. At once while presenting or under reduced motion. @param {boolean} on
   */
  function setDots(on, now = false) {
    const running = dots.getAnimations?.() ?? [];
    const atOnce = now || still() || presenting();
    // Every scroll repaints: the same target leaves a running segment alone, or the width would restart from 0.
    if (on === dotsOn && !(atOnce && running.length)) return;
    dotsOn = on;
    const [flight] = running;
    if (flight && !atOnce && running.length === 1) {
      flight.onfinish = on ? null : () => show(dots, false);
      return flight.reverse();
    }
    for (const a of running) a.cancel();
    show(dots, true);
    if (atOnce) return show(dots, on);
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
      duration: ms("--dur-fade"),
      easing: token("--ease-out"),
    });
    if (!on) a.onfinish = () => show(dots, false);
  }

  return {
    fitSound,
    setDots,
    /** The boxes whose size sets the zones: the item and the stage. @param {(Element | null | undefined)[]} boxes */
    watch(boxes) {
      sized.disconnect();
      for (const box of boxes) if (box) sized.observe(box);
    },
  };
}
