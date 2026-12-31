// The landing (design.md section 6). No scroll listener; style writes are custom properties only.

import { ms, token } from "./core/still.js";

const nav = document.querySelector(".nav");
const sentinel = document.getElementById("sentinel");
if (nav && sentinel)
  new IntersectionObserver(([entry]) => nav.classList.toggle("is-scrolled", !entry?.isIntersecting)).observe(sentinel);

// A jump leaves no hash, a reload opens at the top, and Back keeps the place saved on pagehide.
history.scrollRestoration = "manual";
const dropHash = () => history.replaceState(0, "", location.href.split("#")[0]);
addEventListener("click", (e) => {
  if (e.target instanceof Element && e.target.closest('a[href^="/#"],a[href^="#"]')) setTimeout(dropHash);
});
addEventListener("pagehide", () => history.replaceState({ y: scrollY }, ""));
const kept =
  /** @type {PerformanceNavigationTiming} */ (performance.getEntriesByType("navigation")[0])?.type === "back_forward" &&
  history.state?.y;
if (location.hash) addEventListener("load", () => setTimeout(dropHash));
else if (kept) addEventListener("load", () => scrollTo(0, kept));
else scrollTo(0, 0);

// The sheen and the drifts run only on screen in a visible tab.
const shown = new Map();
const pause = () => {
  for (const [el, on] of shown) el.classList.toggle("is-paused", !on || document.hidden);
};
const watch = new IntersectionObserver((es) => {
  for (const e of es) shown.set(e.target, e.isIntersecting);
  pause();
});
for (const el of document.querySelectorAll(".sheen,.panel,.close-panel")) watch.observe(el);
addEventListener("visibilitychange", pause);

// A link closes the sheet over its jump; Safari 15, 16 keep the attribute but lack the method.
const menu = document.getElementById("nav-links");
menu?.addEventListener("click", (e) => {
  if (e.target instanceof Element && e.target.closest("a") && menu.hasAttribute("popover")) menu.hidePopover?.();
});

const moving = matchMedia("(prefers-reduced-motion: no-preference)");

// A hovering pointer takes the sheen's band (design.md section 8); a failed load makes the word hover-still (site.css).
const h1 = /** @type {HTMLElement} */ (document.querySelector(".hero h1"));
// The handler stays until the first pointer that is not a finger: a tap must not use the load up.
h1.onpointerenter = (e) => {
  if (!moving.matches || e.pointerType === "touch") return;
  h1.onpointerenter = null;
  import("./sheen-follow.js").then(
    (m) => m.follow(),
    () => (h1.className = "still"),
  );
};

if (!CSS.supports("interpolate-size", "allow-keywords")) {
  for (const details of /** @type {NodeListOf<HTMLDetailsElement>} */ (document.querySelectorAll(".faq details"))) {
    // The asked state: `open` lags while a close runs, and find in page opens one without a click.
    let opening = details.open;
    details.addEventListener("toggle", () => {
      if (!details.getAnimations().length) opening = details.open;
    });
    details.querySelector("summary")?.addEventListener("click", (e) => {
      if (!moving.matches) return;
      e.preventDefault();
      const from = details.offsetHeight;
      for (const a of details.getAnimations()) a.cancel();
      opening = !opening;
      details.open = opening;
      const to = details.offsetHeight;
      details.open = true;
      details.animate(
        { height: [`${from}px`, `${to}px`] },
        { duration: ms("--dur-enter"), easing: token("--ease-out") },
      ).onfinish = () => {
        details.open = opening;
      };
    });
  }
}
