// What of the viewer's layout only a measure can say (stage.css lays out the rest): the slide's tap zones, and the Tap for
// Sound badge's fit.
import { STAGED } from "./viewer-media.js";

/** The tap zones: the slide box's halves. @param {{left: number, top: number, width: number, height: number}} box */
const halves = (box) => [
  { ...box, width: box.width / 2 },
  { ...box, left: box.left + box.width / 2, width: box.width / 2 },
];

/**
 * @param {object} parts
 * @param {HTMLElement} parts.frame @param {HTMLElement} parts.tapSound
 * @param {HTMLButtonElement} parts.prev @param {HTMLButtonElement} parts.next
 */
export function createPlacement({ frame, tapSound, prev, next }) {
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

  return {
    fitSound,
    /** The boxes whose size sets the zones: the item and the stage. @param {(Element | null | undefined)[]} boxes */
    watch(boxes) {
      sized.disconnect();
      for (const box of boxes) if (box) sized.observe(box);
    },
  };
}
