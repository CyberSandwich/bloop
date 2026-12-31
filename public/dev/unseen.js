// The sweep in a tab nobody sees (covered, behind another, the screens black or locked). Chrome draws no frame there, so
// what waits for one never comes: requestAnimationFrame, the size and intersection observers, a running animation; and the
// page's timers are slowed. Layout is measured all the same. `clock` beats from a worker, which is not slowed, and `wake`
// gives a framed page all of those from it. What needs paint is not covered: motion as such, what a canvas shows, pictures.

/** @typedef {{add: (beat: () => void, win: Window) => void}} Clock */

/** How often an observer looks. */
const LOOK_MS = 80;

/** The sweep's own beat, one for all its frames; a frame that is gone takes its beats with it. @returns {Clock} */
export function clock() {
  /** @type {Map<() => void, Window>} */
  const beats = new Map();
  new Worker("/dev/tick.js").onmessage = () => {
    for (const [beat, win] of [...beats]) {
      if (win.closed) beats.delete(beat);
      else beat();
    }
  };
  return { add: (beat, win) => void beats.set(beat, win) };
}

/** A page's timers and frames, by the clock. @param {any} win @param {Clock} beat */
function timers(win, beat) {
  let id = 1;
  /** @type {Map<number, {at: number, run: () => void}>} */
  const due = new Map();
  const later = (/** @type {number} */ ms, /** @type {() => void} */ run) => {
    due.set(id, { at: win.performance.now() + Math.max(0, Number(ms) || 0), run });
    return id++;
  };
  win.setTimeout = (/** @type {any} */ fn, /** @type {number} */ ms, /** @type {any[]} */ ...rest) =>
    later(ms, () => fn(...rest));
  win.requestAnimationFrame = (/** @type {(now: number) => void} */ fn) => later(0, () => fn(win.performance.now()));
  win.requestIdleCallback = (/** @type {(deadline: object) => void} */ fn) =>
    later(0, () => fn({ didTimeout: false, timeRemaining: () => 10 }));
  win.clearTimeout =
    win.cancelAnimationFrame =
    win.cancelIdleCallback =
      (/** @type {number} */ which) => void due.delete(which);
  beat.add(() => {
    const now = win.performance.now();
    for (const [which, { at, run }] of [...due].sort((a, b) => a[1].at - b[1].at)) {
      if (at > now || !due.delete(which)) continue;
      try {
        run();
      } catch (error) {
        win.reportError(error);
      }
    }
  }, win);
}

/** An observer that looks at every beat and tells what changed. @param {any} win @param {Clock} beat @param {(el: any, options: any) => any} look */
function watcher(win, beat, look) {
  return class {
    /** @param {(entries: any[], self: any) => void} tell @param {any} [options] */
    constructor(tell, options = {}) {
      /** @type {Map<Element, string>} */
      this.seen = new Map();
      let looked = 0;
      beat.add(() => {
        // Each look lays the page out anew: at every beat they would leave no time for anything else.
        if (!this.seen.size || win.performance.now() - looked < LOOK_MS) return;
        looked = win.performance.now();
        const entries = [];
        for (const [el, before] of this.seen) {
          const { mark, ...entry } = look(el, options);
          if (mark === before) continue;
          this.seen.set(el, mark);
          entries.push({ target: el, ...entry });
        }
        if (!entries.length) return;
        try {
          tell.call(this, entries, this);
        } catch (error) {
          win.reportError(error);
        }
      }, win);
    }
    observe(/** @type {Element} */ el) {
      if (!this.seen.has(el)) this.seen.set(el, "");
    }
    unobserve(/** @type {Element} */ el) {
      this.seen.delete(el);
    }
    disconnect() {
      this.seen.clear();
    }
    takeRecords() {
      return [];
    }
  };
}

/** What a size observer says of an element. @param {any} win @param {any} el */
function sized(win, el) {
  const css = win.getComputedStyle(el);
  const n = (/** @type {string} */ name) => Number.parseFloat(css[name]) || 0;
  const pad = { x: n("paddingLeft") + n("paddingRight"), y: n("paddingTop") + n("paddingBottom") };
  const edge = { x: n("borderLeftWidth") + n("borderRightWidth"), y: n("borderTopWidth") + n("borderBottomWidth") };
  // The computed size is that of the box `box-sizing` names, before any transform; "auto" where nothing is drawn.
  const whole = css.boxSizing === "border-box";
  const w = Math.max(0, n("width") - (whole ? pad.x + edge.x : 0));
  const h = Math.max(0, n("height") - (whole ? pad.y + edge.y : 0));
  return {
    mark: `${w} ${h}`,
    contentRect: new win.DOMRect(n("paddingLeft"), n("paddingTop"), w, h),
    contentBoxSize: [{ inlineSize: w, blockSize: h }],
    borderBoxSize: [{ inlineSize: w + pad.x + edge.x, blockSize: h + pad.y + edge.y }],
  };
}

/** What an intersection observer says of an element. @param {any} win @param {any} el @param {any} options */
function met(win, el, options) {
  const root = options.root?.getBoundingClientRect?.() ?? new win.DOMRect(0, 0, win.innerWidth, win.innerHeight);
  const said = String(options.rootMargin || "0px").split(/\s+/);
  const [top, right, bottom, left] = [0, 1, 2, 3].map((side) => {
    const one = said[side] ?? said[side - 2] ?? said[0] ?? "0";
    return Number.parseFloat(one) * (one.endsWith("%") ? (side % 2 ? root.width : root.height) / 100 : 1);
  });
  const box = el.getBoundingClientRect();
  const w = Math.min(box.right, root.right + right) - Math.max(box.left, root.left - Number(left));
  const h = Math.min(box.bottom, root.bottom + bottom) - Math.max(box.top, root.top - Number(top));
  const isIntersecting = el.checkVisibility() && w >= 0 && h >= 0;
  const area = box.width * box.height;
  const intersectionRatio = isIntersecting ? (area ? (w * h) / area : 1) : 0;
  const passed = [options.threshold ?? 0].flat().filter((step) => intersectionRatio >= step).length;
  return {
    mark: `${isIntersecting} ${passed}`,
    isIntersecting,
    intersectionRatio,
    boundingClientRect: box,
    rootBounds: root,
  };
}

/** Before the page's own code runs. @param {any} win @param {Clock} beat */
export function wake(win, beat) {
  Object.defineProperty(win.document, "hidden", { get: () => false });
  Object.defineProperty(win.document, "visibilityState", { get: () => "visible" });
  // First in line, so that no page hears of a change it cannot see.
  win.document.addEventListener("visibilitychange", (/** @type {Event} */ e) => e.stopImmediatePropagation());
  timers(win, beat);
  win.ResizeObserver = watcher(win, beat, (el) => sized(win, el));
  win.IntersectionObserver = watcher(win, beat, (el, options) => met(win, el, options));
  // An animation's clock stands still too: each is at its end by the next beat, one without an end stays at its start.
  const animate = win.Element.prototype.animate;
  win.Element.prototype.animate = function (/** @type {any[]} */ ...args) {
    const run = animate.apply(this, args);
    win.setTimeout(() => {
      if (run.playState === "running" && Number.isFinite(run.effect?.getComputedTiming().endTime)) run.finish();
    }, 0);
    return run;
  };
}
