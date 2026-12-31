// Where the toast stack stands on a page with one card: `placeToast` is the rule, `keepClear` reads the page and writes
// its answer on the stack (--toast-lift, data-place, --over-w, --over-h; toast.css draws the states).

const GAP = 8;
/** The card's own padding: a toast that only meets its side covers nothing. */
const EDGE = 16;
/** The least a button alone may be, px. */
const PRESS = 44;

/** @typedef {{left: number, right: number, top: number, bottom: number}} Box */
/**
 * `stack` is the toasts' box as the stylesheet alone lays it out; `action` whether the newest has one; `keep` what is
 * never covered; `give` what may be, whole.
 * @typedef {{window: {width: number, height: number}, stack: Box, count: number, action: boolean, keep: Box[], give: Box[], card: Box}} Facts
 */
/** `x` the middle and `bottom` the foot of the box it takes. @typedef {{state: "plain" | "over" | "act", x: number, bottom: number, width: number, height: number}} Place */

/** @param {number} v @param {number} low @param {number} high (too little room: the middle) */
const within = (v, low, high) => (low > high ? (low + high) / 2 : Math.max(low, Math.min(high, v)));

/** @param {number} x @param {number} bottom @param {number} width @param {number} height @returns {Box} */
const boxAt = (x, bottom, width, height) => ({
  left: x - width / 2,
  right: x + width / 2,
  top: bottom - height,
  bottom,
});

/** @param {Box} a @param {Box} b */
const covers = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** Too near: closer than the gap above or below. @param {Box} a @param {Box} b */
const near = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom + GAP && a.bottom > b.top - GAP;

/** @param {Facts} facts @returns {Place} */
function placeToast({ window: view, stack, count, action, keep, give, card }) {
  const width = stack.right - stack.left;
  const height = stack.bottom - stack.top;
  // Named one by one: the page hands in a DOMRect, whose sides a spread leaves out.
  const inner = { left: card.left + EDGE, right: card.right - EDGE, top: card.top, bottom: card.bottom };
  const things = [...keep, ...give, inner];
  /** @param {number} x */
  const inView = (x) => within(x, width / 2 + GAP, view.width - width / 2 - GAP);
  /** @param {number} x @param {number} bottom @returns {Place} */
  const plain = (x, bottom) => ({ state: "plain", x, bottom, width, height });

  // The foot as the stylesheet has it; else over whatever is lowest in the way, on the card's middle.
  const own = (stack.left + stack.right) / 2;
  if (!things.some((r) => near(stack, r))) return plain(own, stack.bottom);
  const middle = inView((card.left + card.right) / 2);
  let bottom = stack.bottom;
  while (bottom - height >= GAP) {
    const at = boxAt(middle, bottom, width, height);
    const hit = things.find((r) => near(at, r));
    if (!hit) return plain(middle, bottom);
    bottom = hit.top - GAP;
  }

  if (count === 1) {
    const parts = [...give].sort((a, b) => b.bottom - a.bottom);
    /** One part, covered whole, and nothing else that is kept or given. @param {Box} part @param {number} w @param {number} h @returns {Omit<Place, "state"> | null} */
    const on = (part, w, h) => {
      const wide = Math.min(view.width, Math.max(w, part.right - part.left));
      const tall = Math.max(h, part.bottom - part.top);
      // Wider than what it stands for, it keeps off the window's edge like any other toast.
      const off = wide > part.right - part.left && wide + 2 * GAP <= view.width ? GAP : 0;
      const x = within((part.left + part.right) / 2, wide / 2 + off, view.width - wide / 2 - off);
      const foot = within((part.top + part.bottom + tall) / 2, tall, view.height);
      const at = boxAt(x, foot, wide, tall);
      const taken = [...keep, ...give.filter((other) => other !== part)].some((r) => covers(at, r));
      return taken ? null : { x, bottom: foot, width: wide, height: tall };
    };
    for (const part of parts) {
      const at = height <= part.bottom - part.top + 2 * GAP && on(part, width, height);
      if (at) return { state: "over", ...at };
    }
    if (action)
      for (const part of parts) {
        const at = on(part, PRESS, PRESS);
        if (at) return { state: "act", ...at };
      }
  }

  // The corner at the top; where a control is there, the highest free place, at a side before the middle.
  const sides = [view.width - GAP - width / 2, GAP + width / 2, view.width / 2].map(inView);
  for (const avoid of [[...keep, ...give], keep]) {
    /** @type {Place | null} */
    let best = null;
    for (const x of sides) {
      let foot = height + GAP;
      while (foot <= view.height) {
        const at = boxAt(x, foot, width, height);
        const hit = avoid.find((r) => covers(at, r));
        if (!hit) {
          if (!best || foot < best.bottom) best = plain(x, foot);
          break;
        }
        foot = hit.bottom + GAP + height;
      }
    }
    if (best) return best;
  }
  return plain(inView(view.width), height + GAP);
}

/** The page's document; this file is type-checked without the DOM library, as the tests import its types. @type {any} */
const g = globalThis;

/** What is never covered: controls, found without a mark, and what a page marks as read. */
const KEPT = 'a[href], button, input, select, textarea, label, summary, iframe, [data-toast="keep"]';
const GIVE = '[data-toast="give"]';

/** @param {any} node its box, or null where it takes no room */
const boxOf = (node) => {
  const r = node.getBoundingClientRect();
  return r.width && r.height ? r : null;
};

/** @param {Iterable<any>} nodes @returns {Box[]} */
const boxes = (nodes) => [...nodes].map(boxOf).filter((r) => r !== null);

/** What gave its place to a toast is back. */
const uncover = () => {
  for (const part of g.document.querySelectorAll(GIVE)) part.style.opacity = "";
};

/** @param {any} stack */
function release(stack) {
  uncover();
  stack.removeAttribute("data-place");
  stack.style.translate = "";
  for (const name of ["--toast-lift", "--over-w", "--over-h"]) stack.style.removeProperty(name);
}

/** @param {any} main the card @param {any} stack @param {any} [notice] */
function settle(main, stack, notice) {
  const toasts = [...stack.children].filter((t) => !t.classList.contains("out"));
  uncover();
  // The last one fades where it stands.
  if (!toasts.length) return;
  // Measured as the stylesheet alone has it, at the window's foot: a page's own lift is only for while this is not in.
  release(stack);
  stack.style.setProperty("--toast-lift", "0px");
  const rows = boxes(toasts);
  if (!rows.length) return;
  const stacked = {
    left: Math.min(...rows.map((r) => r.left)),
    right: Math.max(...rows.map((r) => r.right)),
    top: Math.min(...rows.map((r) => r.top)),
    bottom: Math.max(...rows.map((r) => r.bottom)),
  };
  const width = g.document.documentElement.clientWidth;
  const place = placeToast({
    window: { width, height: g.innerHeight },
    stack: stacked,
    count: toasts.length,
    action: !!toasts.at(-1).querySelector(".toast-act:not(.toast-close)"),
    keep: boxes([
      ...[...g.document.querySelectorAll(KEPT)].filter((n) => !n.closest(".toast-stack") && !n.closest(GIVE)),
      ...(notice?.children ?? []),
    ]),
    give: boxes(g.document.querySelectorAll(GIVE)),
    // Not shown now, it is a point: in nothing's way, on the window's middle.
    card: boxOf(main) ?? { left: width / 2, right: width / 2, top: 0, bottom: 0 },
  });
  const lift = stacked.bottom - place.bottom;
  // A state's toast stands on the stack's middle (toast.css), a plain one where the stylesheet put it.
  const own = place.state === "plain" ? stacked : stack.getBoundingClientRect();
  const from = (own.left + own.right) / 2;
  if (lift) stack.style.setProperty("--toast-lift", `${lift}px`);
  if (place.state !== "plain") {
    stack.setAttribute("data-place", place.state);
    stack.style.setProperty("--over-w", `${place.width}px`);
    stack.style.setProperty("--over-h", `${place.height}px`);
    // What gives its place goes whole: nothing of it shows beside the toast or through it.
    const taken = boxAt(place.x, place.bottom, place.width, place.height);
    for (const part of g.document.querySelectorAll(GIVE)) {
      const box = boxOf(part);
      if (box && covers(taken, box)) part.style.opacity = "0";
    }
  }
  if (place.x !== from) stack.style.translate = `${place.x - from}px`;
}

/**
 * Keeps the page's toasts off what is used, from the call on. While no stack stands in the page it only waits for one.
 * A dialog that takes the stack gets it with nothing of the page's on it.
 * @param {any} main the card @param {any} [notice] what stands under it
 * @param {AbortSignal} [signal] ends it, on a page that has its toasts elsewhere the rest of the time
 * @returns {() => void} for a page whose parts change under a standing toast: looks again
 */
export function keepClear(main, notice, signal) {
  const { body } = g.document;
  /** @type {any} */
  let stack = null;
  let asked = false;
  const ask = () => {
    if (asked) return;
    asked = true;
    g.requestAnimationFrame(() => {
      asked = false;
      if (stack) settle(main, stack, notice);
    });
  };
  const sizes = new g.ResizeObserver(ask);
  const rows = new g.MutationObserver(ask);
  const look = () => {
    const now = body.querySelector(":scope > .toast-stack");
    if (now === stack) return;
    if (stack) release(stack);
    sizes.disconnect();
    rows.disconnect();
    g.removeEventListener("resize", ask);
    stack = now;
    if (!stack) return;
    for (const node of [main, notice, stack]) if (node) sizes.observe(node);
    rows.observe(stack, { childList: true });
    g.addEventListener("resize", ask);
    ask();
  };
  const stacks = new g.MutationObserver(look);
  stacks.observe(body, { childList: true });
  signal?.addEventListener("abort", () => {
    for (const watch of [stacks, sizes, rows]) watch.disconnect();
    g.removeEventListener("resize", ask);
    stack = null;
    uncover();
  });
  look();
  return ask;
}
