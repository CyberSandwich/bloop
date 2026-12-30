// A visitor's file (src/shared/public/render.ts): which page is in view, a step by arrow or button, full screen. The page
// is whole without it: everything that needs it is `data-script` and hidden until here. The public Worker loads it as one
// file with what it imports (tools/build-assets.mjs).
import { still } from "./core/still.js";

/** The bar leaves full screen after this long with no touch, move or key. */
const REST_MS = 3000;

/** @param {string} selector @returns {HTMLElement[]} */
const all = (selector) => [...document.querySelectorAll(selector)].filter((n) => n instanceof HTMLElement);

/**
 * Counts the page in view, in the bar and in the rail, and steps.
 * @param {HTMLElement[]} items
 */
function paging(items) {
  const [count] = all(".dots");
  // "3 / 12" to the eye, "Slide 3 of 12" to a screen reader.
  const [seenCount, readCount] = count?.children ?? [];
  const [rail] = all(".show-rail");
  const rows = all(".show-rail .row");
  const steps = all("[data-step]");
  let at = -1;
  /** The page still scrolls to where a step leads: `at` is that page already, whatever passes by. */
  let isStepping = false;

  /** @param {number} i */
  const mark = (i) => {
    if (i === at) return;
    rows[at]?.removeAttribute("aria-current");
    at = i;
    if (seenCount) seenCount.textContent = `${i + 1} / ${items.length}`;
    if (readCount) readCount.textContent = `${count?.dataset.unit} ${i + 1} of ${items.length}`;
    const row = rows[i];
    row?.setAttribute("aria-current", "true");
    if (rail && row) rail.scrollTop = row.offsetTop - rail.clientHeight / 2;
    for (const step of steps) step.setAttribute("aria-disabled", String(!items[i + Number(step.dataset.step)]));
  };
  /** @type {Map<Element, number>} how much of each page is in view */
  const seen = new Map();
  const watch = new IntersectionObserver(
    (entries) => {
      for (const { target, intersectionRatio } of entries) seen.set(target, intersectionRatio);
      const part = (/** @type {number} */ i) => seen.get(/** @type {HTMLElement} */ (items[i])) ?? 0;
      if (isStepping) return;
      // The one in view stays unless another shows more of itself.
      let best = Math.max(at, 0);
      for (const i of items.keys()) if (part(i) > part(best) + 0.01) best = i;
      mark(best);
    },
    { threshold: [0, 0.25, 0.5, 0.75, 1] },
  );
  for (const item of items) watch.observe(item);
  mark(0);

  /** @param {ScrollBehavior} behavior */
  const show = (behavior) => {
    // A slide stands in the middle of the window; a page longer than the window starts at its top.
    const block = items[at]?.querySelector(".wide, .photo") ? "center" : "start";
    items[at]?.scrollIntoView({ block, behavior });
  };
  /** @param {number} by */
  const step = (by) => {
    if (!items[at + by]) return;
    mark(at + by);
    isStepping = true;
    show(still() ? "auto" : "smooth");
  };
  for (const one of steps) one.addEventListener("click", () => step(Number(one.dataset.step)));
  const arrived = () => {
    isStepping = false;
  };
  // There, or a hand scrolls the page elsewhere. The last page may never move, so a step alone does not end this.
  for (const type of ["scrollend", "wheel", "touchmove", "pointerdown", "keydown"])
    addEventListener(type, arrived, true);
  return { step, stay: () => show("auto") };
}

/**
 * Full screen for the pages and their bar, where the browser has it: an iPhone does not.
 * @param {HTMLElement} main
 * @param {HTMLElement} list
 * @param {() => void} stay
 */
function fullScreen(main, list, stay) {
  const [button] = all("[data-full]");
  if (!button) return () => {};
  button.hidden = !document.fullscreenEnabled;
  const isOn = () => document.fullscreenElement === main;
  const toggle = () => {
    if (button.hidden) return;
    if (isOn()) void document.exitFullscreen();
    // A browser may still say no (a window behind others): the page then stays as it is.
    else
      main.requestFullscreen().then(
        () => list.focus({ preventScroll: true }),
        () => {},
      );
  };
  button.addEventListener("click", toggle);

  let rest = 0;
  const wake = () => {
    main.classList.remove("is-idle");
    clearTimeout(rest);
    if (!isOn()) return;
    rest = setTimeout(() => {
      if (!main.querySelector(".fm-controls :focus-visible")) main.classList.add("is-idle");
    }, REST_MS);
  };
  for (const type of ["pointerdown", "pointermove", "keydown", "focusin"]) main.addEventListener(type, wake);
  document.addEventListener("fullscreenchange", () => {
    button.textContent = isOn() ? "Close" : "Full Screen";
    // Another box scrolls now: the page in view is brought back into it.
    stay();
    wake();
  });
  return toggle;
}

const [main] = all(".show-main");
const [list] = all(".show-pages");
if (main && list) {
  for (const node of all("[data-script]")) node.hidden = false;
  const items = all(".show-pages > li");
  const pages = items.length > 1 ? paging(items) : null;
  const toggle = fullScreen(main, list, () => pages?.stay());
  const [bar] = all(".fm-controls");
  if (bar) bar.hidden = !bar.querySelector(":scope > :not([hidden])");

  addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    // Page Up, Page Down and Space stay the browser's.
    const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (by && pages) {
      e.preventDefault();
      pages.step(by);
    }
    // A letter alone acts only while the pages have the focus (WCAG 2.1.4).
    if (e.key === "f" && list.contains(document.activeElement)) toggle();
  });
}
