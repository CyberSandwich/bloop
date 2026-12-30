// DOM helpers. Never innerHTML: the CSP's Trusted Types forbid it, so text goes in as text.
import { isFramed as framed } from "./framing.js";

/** @param {string} id @returns {HTMLElement} */
export function byId(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el;
}

/** Takes `then` once the element's own transitions end (a popover or dialog that fades out stays displayed until then), at once when it has none. @param {Element} el @param {() => void} then */
export const linger = (el, then) => {
  const running = el.getAnimations();
  if (running.length === 0) return then();
  void Promise.allSettled(running.map((a) => a.finished)).then(then);
};

/** @param {HTMLElement} el @param {string} text */
export function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

/** @param {HTMLElement} el @param {boolean} visible */
export function show(el, visible) {
  el.hidden = !visible;
}

/**
 * ARIA states are enumerated, not boolean attributes: an empty value reads as false, so `toggleAttribute`
 * cannot set one. On writes "true"; off removes the attribute.
 * @param {Element} el @param {`aria-${string}`} name @param {boolean} on
 */
export function ariaFlag(el, name, on) {
  if (on) el.setAttribute(name, "true");
  else el.removeAttribute(name);
}

// The ring follows a key only: a room screen often has no input of its own (WCAG 2.4.7). `.keyed` on the root gives
// CSS the same rule, for focus a dialog moves on opening.
let keyed = false;
for (const t of ["keydown", "pointerdown"])
  addEventListener(
    t,
    (e) => {
      keyed = e.type === "keydown";
      document.documentElement.classList.toggle("keyed", keyed);
    },
    true,
  );

/** Focus to a heading (tabindex="-1") or a row. */
export function focusTitle(/** @type {HTMLElement} */ title) {
  title.focus({ preventScroll: true, focusVisible: keyed });
}

/** True when a state change took the focused control away, so focus must land somewhere sensible. */
export function lostFocus() {
  const active = document.activeElement;
  return !active || active === document.body || !document.body.contains(active);
}

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, string>} [attrs]
 * @param {(Node | string)[]} [children]
 * @returns {HTMLElementTagNameMap[K]}
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

export { icon } from "./svg.js";

/** Runs `fn` at most once per animation frame. */
export function frameThrottle(/** @type {() => void} */ fn) {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      fn();
    });
  };
}

/** A lazy part, or null once it fails or takes longer than `ms`: the page goes on without it. @template T @param {Promise<T>} load @param {number} ms @returns {Promise<T | null>} */
export const within = (load, ms) =>
  Promise.race([load, new Promise((done) => setTimeout(done, ms, null))]).catch(() => null);

/** A page restored from the back-forward cache reloads: its socket and any leave under way are gone. */
export const reloadOnRestore = () => addEventListener("pageshow", (e) => e.persisted && location.reload());

/** True when this page is framed (core/framing.js). */
export const isFramed = () => framed(window);

/** "ws" or "wss" URL for a path on this origin. */
export const wsUrl = (/** @type {string} */ path) =>
  `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${path}`;
