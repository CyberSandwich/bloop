// DOM helpers. Never innerHTML: the CSP's Trusted Types forbid it, so text goes in as text.
export * from "./dom.js";
export { icon } from "./svg.js";

/** Takes `then` once the element's own transitions end (a popover or dialog that fades out stays displayed until then), at once when it has none. @param {Element} el @param {() => void} then */
export const linger = (el, then) => {
  const running = el.getAnimations();
  if (running.length === 0) return then();
  void Promise.allSettled(running.map((a) => a.finished)).then(then);
};

/**
 * ARIA states are enumerated, not boolean attributes: an empty value reads as false, so `toggleAttribute`
 * cannot set one. On writes "true"; off removes the attribute.
 * @param {Element} el @param {`aria-${string}`} name @param {boolean} on
 */
export function ariaFlag(el, name, on) {
  if (on) el.setAttribute(name, "true");
  else el.removeAttribute(name);
}

/** True when a state change took the focused control away, so focus must land somewhere sensible. */
export function lostFocus() {
  const active = document.activeElement;
  // Hidden in this very task, it still counts as focused until the next frame.
  return !active || active === document.body || !document.body.contains(active) || !active.getClientRects().length;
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

/** "ws" or "wss" URL for a path on this origin. */
export const wsUrl = (/** @type {string} */ path) =>
  `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${path}`;
