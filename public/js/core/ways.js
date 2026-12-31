// Fits the two ways in (qr-card.css) to the box round them, the room screen's page and a module's stage alike: the box is
// read once, ways-fit.js says what stands how large, and it is written once ([data-fit]). Never a viewport query. And what
// the two copy buttons do.
import { frameThrottle } from "./ui.js";
import { arrange } from "./ways-fit.js";

/** @import {Parts, Room, Size} from "./ways-fit.js" */

/**
 * @param {{root: HTMLElement, ways: HTMLElement, bar?: HTMLElement[]}} at `root`: the box, whose scroll-padding says how
 *   far its safe edges lie in; `ways`: what stands in it; `bar`: buttons over its corners
 */
export function fitter({ root, ways, bar = [] }) {
  const heads = () => /** @type {HTMLElement[]} */ ([...ways.querySelectorAll(":scope > .way > .head")]);
  /** The parts in their own type's size, until their words, their font or the sheet's phone sizes change. @type {Parts | null} */
  let parts = null;
  let phone = false;

  /** Draws each shape of the typed card once, unseen, so that every em stays the sheet's. @returns {Parts} */
  function measure() {
    const steps = /** @type {HTMLElement} */ (ways.querySelector(".steps"));
    const size = (/** @type {Element} */ el, /** @type {number} */ type) => {
      const { width, height } = el.getBoundingClientRect();
      return { w: width / type, h: height / type };
    };
    root.classList.add("is-probing");
    /** @type {Record<string, Size>} */
    const shapes = {};
    for (const [small, type] of /** @type {[string, number][]} */ ([
      ["small ", 15],
      ["", 17],
    ])) {
      ways.style.setProperty("--fs", `${type}px`);
      for (const shape of ["tall", "flat", "flat close", "row"]) {
        root.dataset.fit = `${small}over ${shape} stacked`;
        shapes[small + shape] = size(steps, type);
      }
    }
    const [scan, type] = heads().map((el) => size(el, 17));
    root.classList.remove("is-probing");
    return { scan: /** @type {Size} */ (scan), type: /** @type {Size} */ (type), steps: shapes };
  }

  /** @returns {Room} */
  function room() {
    const { clientWidth: w, clientHeight: h } = root;
    const css = getComputedStyle(root);
    const [top = 0, right = 0, bottom = 0, left = 0] = [
      css.scrollPaddingTop,
      css.scrollPaddingRight,
      css.scrollPaddingBottom,
      css.scrollPaddingLeft,
    ].map(parseFloat);
    const all = { w, h, top, right, bottom, left, bar: top, back: 0, here: 0 };
    for (const el of bar) {
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      all.bar = Math.max(all.bar, r.bottom);
      if (r.left < w / 2) all.back = Math.max(all.back, r.right);
      else all.here = Math.max(all.here, w - r.left);
    }
    return all;
  }

  function fit() {
    const slim = innerWidth < 600;
    if (!parts || slim !== phone) parts = measure();
    phone = slim;
    const it = arrange(parts, room(), devicePixelRatio);
    root.dataset.fit = it.fit;
    root.style.padding = it.pad.map((side) => `${side}px`).join(" ");
    for (const [name, px] of Object.entries({ qr: it.qr, fs: it.type, apart: it.apart, gap: it.gap, or: it.line }))
      ways.style.setProperty(`--${name}`, `${px}px`);
  }

  /**
   * Fits again when the box, the screen's density or the words' own width changes, never for what the fit itself changed.
   * @param {() => void} [run] in place of `fit` alone @returns {() => void} ends it
   */
  function watch(run = fit) {
    const again = frameThrottle(run);
    const seen = new ResizeObserver((entries) => {
      for (const { target, borderBoxSize } of entries) {
        if (target !== root) {
          const width = borderBoxSize[0]?.inlineSize ?? 0;
          const own = parts && (target === heads()[0] ? parts.scan : parts.type).w;
          const type = parseFloat(ways.style.getPropertyValue("--fs"));
          // In a column the shorter head is as wide as the longer.
          if (!own || !type || !width || root.dataset.fit?.includes("column")) continue;
          if (Math.abs(width / type - own) < own * 0.02) continue;
          parts = null;
        }
        again();
      }
    });
    for (const el of [root, ...heads()]) seen.observe(el, { box: "border-box" });
    /** @type {MediaQueryList} */
    let density;
    const dense = () => {
      density?.removeEventListener("change", dense);
      if (density) again();
      density = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      density.addEventListener("change", dense);
    };
    dense();
    return () => {
      seen.disconnect();
      density.removeEventListener("change", dense);
    };
  }

  return { fit, watch };
}

const SHOWN_MS = 1500;

/**
 * The copy buttons: to the clipboard, a check on the one pressed for 1.5 s.
 * @param {[HTMLElement, () => string | null][]} buttons each with what it copies @param {HTMLElement} says a live region
 * @returns {() => void} takes the check and the words off
 */
export function copies(buttons, says) {
  let timer = 0;
  function off() {
    clearTimeout(timer);
    for (const [b] of buttons) b.classList.remove("is-copied");
    says.textContent = "";
  }
  /** In the next frame: the same words put back within one task are not said again. @param {string} words */
  function say(words) {
    requestAnimationFrame(() => {
      says.textContent = words;
    });
    timer = window.setTimeout(off, SHOWN_MS);
  }
  for (const [button, text] of buttons)
    button.addEventListener("click", () => {
      const words = text();
      if (!words) return;
      off();
      (navigator.clipboard?.writeText(words) ?? Promise.reject()).then(
        () => {
          button.classList.add("is-copied");
          say("Copied");
        },
        () => say("Couldn't Copy"),
      );
    });
  return off;
}
