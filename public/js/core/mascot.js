// The mark, afloat beside the card: it floats in, bobs for about 9 s and rests; the eyes follow the pointer always. A
// pointer that moves near it, a tap or a drag wakes it; dragged it is thrown and drifts home. Decorative (the host is
// aria-hidden, nothing here is focusable), and a drag changes nothing else on the page. Loaded lazily, after first paint.
// Every picture is drawn once and from then on only moved, turned, stretched or faded, which the browser does alone:
// the one frame callback runs while it moves, its eyes catch up or a print waits for its dots, never at rest.
import { timing } from "./motion.js";
import { Puck } from "./puck.js";
import { el, icon } from "./ui.js";

/** The ring's outline, as a share of the drawing's half width. */
const SHARE = 11.56 / 12;
/** How long it lies there, once its throw is spent, before it sets out for home; held still, before the frames stop. */
const HOME_WAIT_S = 0.25;
/** The trail's dots: the grid, a dot, the strongest one afloat and in a print. */
const GAP = 12,
  SIZE = 1.4,
  PEAK = 0.4,
  FAINT = 0.2;
/**
 * The prints it leaves as it moves: how many at most, how far apart in radii, how long each takes to fade. Close and
 * faint, so where they overlap they blend into one tail; enough of them that a fast throw rarely reuses one still showing.
 */
const MOST = 24,
  APART = 0.25,
  FADE_MS = 1400;
/** How far the eyes go, as a share of the drawing's width, and how long they take to close most of the gap. */
const REACH = 270 / 1880,
  REST = 196 / 1880,
  LAG_S = 0.05;
/** A pointer this many radii from its middle wakes it. */
const NEAR = 2;

/** The mark (favicon.svg) in the 24 grid, as two layers, so a look moves one and redraws nothing. */
const ring = () =>
  icon([
    ["circle", { cx: "12", cy: "12", r: "11.56", fill: "currentColor", stroke: "none" }],
    ["circle", { class: "m-in", cx: "12", cy: "12", r: "9", stroke: "none" }],
  ]);
const eyes = () => {
  const svg = icon([["path", { d: "M12 10V14M17 10V14", "stroke-width": "2.55" }]]);
  svg.classList.add("m-eyes");
  return svg;
};
/** The clock of a shape that changes. */
const morph = () => timing("--dur-morph", "--ease-morph");
/** A canvas of no size holds no memory. @param {HTMLCanvasElement[]} canvases */
const wipe = (canvases) => {
  for (const canvas of canvases) canvas.width = canvas.height = 0;
};

/** @typedef {[number, number]} Pt */
/**
 * Where the browser lacks what it needs, this or `enter` throws and the host is left as it was.
 * @typedef {{ el: Element }} Thing what it may not cover
 * @param {HTMLElement} host the page's box for it, laid out and sized by the page; it is aria-hidden
 * @param {{ things: () => Thing[], changing: () => boolean }} page `changing`: the things are moving now
 */
export function mount(host, { things, changing }) {
  // `due`: when it first shows, while it has no dots yet. A canvas of no size has none.
  const prints = Array.from({ length: MOST }, () => ({
    el: el("canvas", { class: "m-print" }),
    run: /** @type {Animation | null} */ (null),
    due: 0,
  }));
  const inks = prints.map((p) => p.el);
  const wakes = ["m-wake is-below", "m-wake is-above"].map((c) => el("canvas", { class: c }));
  const eye = eyes();
  const body = el("div", { class: "m-body" }, [ring()]);
  const roll = el("div", { class: "m-roll" }, [body, eye]);
  const float = el("div", { class: "m-float" }, [roll]);
  const hero = el("div", { class: "m-hero" }, [...wakes, float]);
  wipe(inks);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let dead = false;
  let calm = reduced.matches;

  /** @type {Pt} */
  let home = [0, 0];
  /** Its radius; 0 while it is not shown. */
  let r = 0;
  /** What it keeps off, as last read. @type {import("./puck.js").Page} */
  const around = { boxes: [], room: [0, 0] };
  /** @type {Puck | null} */
  let puck = null;
  /** @type {Pt | null} */
  let grip = null;
  /** @type {Pt} */
  let pointer = [0, 0];
  /** @type {Pt | null} */
  let mouse = null;
  /** @type {Pt} */
  let look = [REST, 0];
  /** Where it left its last print, and which is next: the oldest. @type {Pt} */
  let last = [0, 0];
  let next = 0;
  let frame = 0;
  let seen = 0;
  let quiet = 0;
  /** @type {Animation[]} */
  let trip = [];

  /** Every way in from the browser: once one throws, the mark is gone whole. @template {unknown[]} A @param {(...args: A) => void} fn */
  function safe(fn) {
    return (/** @type {A} */ ...args) => {
      if (dead) return;
      try {
        fn(...args);
      } catch (error) {
        quit();
        reportError(error);
      }
    };
  }
  /** @param {EventTarget} to @param {string} type @param {(e: any) => void} fn */
  const on = (to, type, fn) => to.addEventListener(type, safe(fn));
  /** Gives the memory back and leaves the host as it was, so the page can show its still mark. Late calls do nothing. */
  function quit() {
    dead = true;
    r = 0;
    cancelAnimationFrame(frame);
    wipe([...inks, ...wakes]);
    for (const node of [...inks, hero]) node.remove();
    host.classList.remove("mascot");
    host.removeAttribute("aria-hidden");
  }

  const away = () => hero.classList.contains("is-out");
  /** @param {Pt} p @param {Pt} q */
  const far = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  /** @param {Pt} p @param {Pt} q @param {number} t @returns {Pt} */
  const mix = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  /**
   * One disc of dots, the same on each canvas, or a copy of one drawn. At one pixel a point: small and faint, they look
   * no sharper at more, and would take four times the memory. The ink is the canvas's own color (mascot.css: a token).
   * @param {HTMLCanvasElement} canvas @param {(x: number, out: number) => number} light @param {HTMLCanvasElement} [from]
   */
  function draw(canvas, light, from) {
    // Whole steps of the grid, so that prints laid on the page's grid share their dots.
    const half = Math.ceil(r / GAP) * GAP;
    canvas.width = canvas.height = 2 * half;
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
    if (from) return ctx.drawImage(from, 0, 0);
    ctx.fillStyle = getComputedStyle(/** @type {Element} */ (wakes[0])).color;
    for (let y = GAP / 2 - half; y < half; y += GAP)
      for (let x = GAP / 2 - half; x < half; x += GAP) {
        const out = Math.hypot(x, y) / (r - 2 * SIZE);
        if (out > 1) continue;
        ctx.globalAlpha = light(x / r, out);
        ctx.beginPath();
        ctx.arc(x + half, y + half, SIZE, 0, 2 * Math.PI);
        ctx.fill();
      }
  }
  /** Draws the print that shows soonest, one a frame: 24 at once would hold up a frame. True while others wait. */
  function inkNext() {
    const [one, more] = prints.filter((p) => p.due).sort((a, b) => a.due - b.due);
    if (!one || one.due > performance.now() + 16) return one;
    draw(
      one.el,
      (_, out) => FAINT * (1 - out ** 2) ** 2,
      inks.find((c) => c.width),
    );
    one.due = 0;
    return more;
  }
  /** The prints hold their dots only while it is out: home again, once the last has faded, they give the memory back. */
  function dryUp() {
    Promise.all(prints.map(({ run }) => run && run.playState !== "idle" && run.finished)).then(
      () => {
        if (!away()) wipe(inks);
      },
      () => {},
    );
  }
  /** Leaves a print under it, on the page's own grid: it stays there and fades, by the browser alone. @param {Pt} p @param {number} [delay] */
  function print(p, delay = 0) {
    const one = /** @type {(typeof prints)[number]} */ (prints[next]);
    next = (next + 1) % prints.length;
    const half = Math.ceil(r / GAP) * GAP;
    const [left, top] = p.map((v) => Math.round((v - half) / GAP) * GAP);
    one.el.style.transform = `translate(${left}px, ${top}px)`;
    one.due = one.el.width ? 0 : performance.now() + delay;
    // One fade each, played again: making one anew costs far more.
    one.run ??= one.el.animate({ opacity: [1, 0] }, { duration: FADE_MS, easing: "ease-in-out" });
    one.run.effect?.updateTiming({ delay });
    one.run.currentTime = 0;
    one.run.play();
  }
  /** The prints between the last one and here. @param {number} x @param {number} y */
  function track(x, y) {
    const apart = r * APART;
    const gap = far([x, y], last);
    const count = Math.floor(gap / apart);
    if (!count) return;
    const from = last;
    const step = (/** @type {number} */ i) => mix(from, [x, y], (i * apart) / gap);
    for (let i = Math.max(1, count - MOST + 1); i <= count; i++) print(step(i));
    last = step(count);
  }
  /** Those a trip has yet to leave, when it is cut short. @param {boolean} [all] */
  function unprint(all = false) {
    for (const p of prints) {
      // Both are numbers of ms, typed wider.
      if (
        p.run &&
        (all || /** @type {any} */ (p.run.currentTime) < /** @type {any} */ (p.run.effect?.getTiming().delay))
      ) {
        p.run.cancel();
        p.due = 0;
      }
    }
  }
  /** Reads the page: as it starts and while the card changes, since it makes the browser lay the page out. */
  function survey() {
    const { left, top, width, height } = hero.getBoundingClientRect();
    /** @type {Pt} */
    const off = away() && puck ? [puck.x - home[0], puck.y - home[1]] : [0, 0];
    home = [left + width / 2 - off[0], top + height / 2 - off[1]];
    around.room = [innerWidth, innerHeight];
    around.boxes = things()
      .filter(({ el }) => /** @type {HTMLElement} */ (el).offsetWidth)
      .map(({ el }) => {
        const box = el.getBoundingClientRect();
        const corner = Math.min(Number.parseFloat(getComputedStyle(el).borderTopLeftRadius), box.height / 2);
        return {
          left: box.left + corner,
          top: box.top + corner,
          right: box.right - corner,
          bottom: box.bottom - corner,
          corner,
        };
      });
  }
  /** Measures it at home, and draws its dots for that size. Not shown: it goes home and gives its memory back. */
  function settle() {
    if (!hero.offsetWidth) {
      if (r) {
        r = 0;
        unprint(true);
        land();
        wipe(wakes);
        cancelAnimationFrame(frame);
        frame = 0;
      }
      return false;
    }
    const wide = (hero.offsetWidth / 2) * SHARE;
    if (Math.abs(wide - r) > 0.5) {
      r = wide;
      wipe(inks);
      const [low, high] = /** @type {[HTMLCanvasElement, HTMLCanvasElement]} */ (wakes);
      const light = (/** @type {number} */ x) => PEAK * (1 - 0.8 * x ** 2);
      draw(low, light);
      draw(high, light, low);
    }
    survey();
    return true;
  }

  /** @param {number} x @param {number} y */
  const place = (x, y) => `translate(${(x - home[0]).toFixed(1)}px, ${(y - home[1]).toFixed(1)}px)`;
  function paint() {
    if (!puck) return;
    hero.style.transform = place(puck.x, puck.y);
    const [p, q, s] = puck.m.map((v) => v.toFixed(4));
    body.style.transform = `matrix(${p}, ${q}, ${q}, ${s}, 0, 0)`;
  }
  /** The eyes: toward the pointer, or the way it is going. They come a little late, and give way with the body. @param {number} s */
  function gaze(s) {
    /** @type {Pt} */
    let to = [REST, 0];
    const fast = puck && away() ? Math.hypot(puck.ux, puck.uy) : 0;
    if (puck && fast > 150) {
      const pull = (REACH * Math.min(1, fast / 900)) / fast;
      to = [puck.ux * pull, puck.uy * pull];
    } else if (mouse && !grip) {
      const [x, y] = puck && away() ? [puck.x, puck.y] : home;
      const [dx, dy] = [mouse[0] - x, mouse[1] - y];
      const pull = REACH / Math.max(Math.hypot(dx, dy), r);
      to = [dx * pull, dy * pull];
    }
    // Reduced motion: no lag, they simply look.
    const step = calm ? 1 : 1 - Math.exp(-s / LAG_S);
    look = [look[0] + (to[0] - look[0]) * step, look[1] + (to[1] - look[1]) * step];
    const near = Math.hypot(to[0] - look[0], to[1] - look[1]) < 0.0006;
    if (near) look = to;
    const [p, q, d] = puck && away() ? puck.m : /** @type {import("./puck.js").Trio} */ ([1, 0, 1]);
    const half = (/** @type {number} */ v) => (1 + (v - 1) * 0.6).toFixed(3);
    const skew = (q * 0.6).toFixed(3);
    eye.style.transform = `matrix(${half(p)}, ${skew}, ${skew}, ${half(d)}, 0, 0) translate(${((look[0] - REST) * 100).toFixed(2)}%, ${(look[1] * 100).toFixed(2)}%)`;
    return near;
  }

  /** One frame, for as long as anything moves by script or waits to be drawn; then none. */
  const tick = safe((/** @type {number} */ now) => {
    const s = Math.min(Math.max(now - seen, 0), 50) / 1000;
    seen = now;
    let busy = false;
    if (puck && away() && !trip.length) {
      if (changing()) survey();
      const hand = grip && { x: pointer[0] - grip[0], y: pointer[1] - grip[1] };
      puck.run(s, around, hand);
      paint();
      if (!calm) track(puck.x, puck.y);
      // Held, done is still: it goes nowhere (`u`: pressed on a thing it is driven, not going) and its wobble is over.
      const done =
        !changing() &&
        (grip ? s > 0 && Math.hypot(puck.ux, puck.uy) < 1 && puck.off(around) < 0.004 : puck.spent(around));
      quiet = done ? quiet + s : 0;
      busy = quiet < HOME_WAIT_S;
      if (!busy) goHome();
    }
    const looked = gaze(s);
    const waiting = inkNext();
    frame = busy || !looked || waiting ? requestAnimationFrame(tick) : 0;
  });
  function wakeUp() {
    if (frame || !r) return;
    seen = performance.now();
    frame = requestAnimationFrame(tick);
  }
  const roused = () => {
    quiet = 0;
    wakeUp();
  };
  /** Afloat for its --afloat (mascot.css ends it and clears the class); reduced motion: it simply lies there. */
  const bob = () => hero.classList.toggle("is-afloat", !calm && !away());
  /** At home, round, and afloat once more. */
  function land() {
    for (const run of trip) run.cancel();
    trip = [];
    grip = null;
    puck = null;
    hero.classList.remove("is-held", "is-out");
    hero.style.transform = body.style.transform = "";
    dryUp();
    bob();
    wakeUp();
  }
  /**
   * Sails through `by`, corners rounded, as one animation made beforehand: the browser runs it alone.
   * @param {Pt[]} by @param {number} ms @param {(t: number) => number} ease @param {number} [turn] degrees it comes out of
   */
  function sail(by, ms, ease, turn = 0) {
    /** @type {Pt[]} */
    const line = [];
    by.forEach((p, i) => {
      const [before, after] = [by[i - 1], by[i + 1]];
      if (!before || !after) {
        line.push(p);
        return;
      }
      const [a, b] = [before, after].map((q) => mix(p, q, Math.min(0.5, r / (far(p, q) || 1))));
      for (let t = 0; t <= 1; t += 0.125) line.push(mix(mix(a ?? p, p, t), mix(p, b ?? p, t), t));
    });
    // `long[i]`: how far along the line its i-th point lies.
    /** @type {number[]} */
    const long = [];
    for (const [i, p] of line.entries()) long.push(i ? (long[i - 1] ?? 0) + far(line[i - 1] ?? p, p) : 0);
    const total = long[long.length - 1] ?? 0;
    /** @param {number} d @returns {Pt} */
    const spot = (d) => {
      const i = Math.max(
        1,
        long.findIndex((v) => v >= d - 1e-6),
      );
      const [lo, hi] = [long[i - 1] ?? 0, long[i] ?? 0];
      return mix(line[i - 1] ?? home, line[i] ?? home, (d - lo) / (hi - lo || 1));
    };
    // A keyframe a display frame: the browser joins them by straight lines, so fewer would show as a judder.
    const N = Math.max(48, Math.ceil(ms / 16));
    const spots = Array.from({ length: N + 1 }, (_, i) => spot(Math.min(total, total * ease(i / N))));
    const frames = spots.map(([x, y], i) => ({
      transform: `${place(x, y)} rotate(${(turn * (1 - ease(i / N))).toFixed(2)}deg)`,
    }));
    const run = hero.animate(frames, ms);
    trip = [run];
    const apart = Math.max(r * APART, total / MOST);
    spots.reduce((left, spot, i) => {
      if (i && far(left, spot) < apart) return left;
      print(spot, (i / N) * ms);
      return spot;
    }, spots[0] ?? home);
    run.finished.then(safe(land), () => {});
    // Its prints are drawn in frames, each as it first shows.
    wakeUp();
  }
  /** @param {number} t */
  const smooth = (t) => t * t * t * (t * (6 * t - 15) + 10);
  /** Home by the shortest way that keeps off the card: straight, or round one or two of its corners. @param {boolean} [quick] */
  function goHome(quick = false) {
    if (!puck || grip || trip.length || !away()) return;
    if (calm) return land();
    survey();
    /** @param {(b: import("./puck.js").Box) => number} pick @param {(...v: number[]) => number} f */
    const side = (pick, f) => f(...around.boxes.map(pick));
    const [left, top, right, foot] = [
      side((b) => b.left - b.corner, Math.min),
      side((b) => b.top - b.corner, Math.min),
      side((b) => b.right + b.corner, Math.max),
      side((b) => b.bottom + b.corner, Math.max),
    ];
    /** How far from the card. @param {Pt} p */
    const off = ([u, v]) => Math.hypot(u - Math.max(left, Math.min(u, right)), v - Math.max(top, Math.min(v, foot)));
    const { x, y } = puck;
    // The way round keeps 12 px off, or as near as it lies (it rests a hairline off), so it never backs off first; but
    // never so near it would cross the card. Squeezed nearer than that, it may not come nearer still.
    const pad = Math.max(r + 1, Math.min(r + 12, off([x, y])));
    /** @param {Pt[]} by */
    const length = (by) => by.slice(1).reduce((sum, p, i) => sum + far(p, by[i] ?? p), 0);
    /** @param {Pt} p @param {Pt} q */
    const wide = (p, q) =>
      Array.from({ length: 40 }, (_, k) => mix(p, q, k / 39)).every((s) => off(s) > Math.min(pad, off(p)) - 1);
    /** @param {Pt[]} by */
    const clear = (by) => by.every((p, i) => !i || wide(by[i - 1] ?? p, p));
    // Under the card only where the window has room, or it lies under it already.
    const corners = /** @type {Pt[]} */ ([
      [left - pad, top - pad],
      [right + pad, top - pad],
      [right + pad, foot + pad],
      [left - pad, foot + pad],
    ]).filter(([, v]) => v < top || v < around.room[1] - r || y > foot);
    // Round two corners only along one side of the card.
    const pairs = corners.flatMap((c) =>
      corners.filter((d) => d !== c && (d[0] === c[0] || d[1] === c[1])).map((d) => [c, d]),
    );
    const ways = [[], ...corners.map((c) => [c]), ...pairs].map((w) => /** @type {Pt[]} */ ([[x, y], ...w, home]));
    const by = ways.filter(clear).sort((a, b) => length(a) - length(b))[0] ?? [[x, y], home];
    const long = length(by);
    // Round again as it sets out.
    body.animate([{ transform: body.style.transform }, { transform: "none" }], morph());
    body.style.transform = "";
    sail(by, quick ? 500 + long * 0.4 : 900 + long * 0.5, smooth);
  }

  const drop = () => {
    if (!grip || !puck) return;
    grip = null;
    hero.classList.remove("is-held");
    if (calm) puck.vx = puck.vy = 0;
    roused();
  };
  host.setAttribute("aria-hidden", "true");
  host.classList.add("mascot");
  host.append(...inks, hero);
  // A change of its box is how it learns it is no longer shown, or is again, with no layout read of its own.
  new ResizeObserver(
    safe(() => {
      if (!hero.offsetWidth === !!r) settle();
    }),
  ).observe(hero);
  on(reduced, "change", (e) => {
    calm = e.matches;
  });
  on(hero, "pointerdown", (e) => {
    if (e.button) return;
    e.preventDefault();
    hero.setPointerCapture(e.pointerId);
    if (!puck || !away() || trip.length) {
      // Taken from home or on its way: from where it is seen, level from wherever its float had it.
      const box = hero.getBoundingClientRect();
      const bobbing = [float, roll].map((n) => /** @type {const} */ ([n, getComputedStyle(n).transform]));
      for (const run of trip) run.cancel();
      trip = [];
      unprint();
      hero.style.transform = "";
      hero.classList.remove("is-out");
      settle();
      puck = new Puck(box.left + box.width / 2, box.top + box.height / 2, r);
      puck.free(around);
      last = [puck.x, puck.y];
      hero.classList.remove("is-afloat");
      hero.classList.add("is-out");
      if (!calm) {
        const clock = morph();
        for (const [n, transform] of bobbing) n.animate([{ transform }, { transform: "none" }], clock);
      }
    } else survey();
    pointer = [e.clientX, e.clientY];
    grip = [pointer[0] - puck.x, pointer[1] - puck.y];
    hero.classList.add("is-held");
    roused();
  });
  on(hero, "pointermove", (e) => {
    if (!grip) return;
    pointer = [e.clientX, e.clientY];
    roused();
  });
  // Lost capture: a release this page never heard of (over another window or tab, or taken away) lets go too.
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) on(hero, type, drop);
  on(globalThis, "blur", drop);
  on(hero, "dblclick", () => goHome(true));
  // The bob has run its course: it lies level where it was.
  on(hero, "animationend", (e) => {
    if (e.animationName === "m-bob") hero.classList.remove("is-afloat");
  });
  on(globalThis, "resize", () => {
    unprint(true);
    land();
    settle();
  });
  on(document, "pointermove", (e) => {
    if (e.pointerType !== "mouse" || !r || document.hidden) return;
    if (!e.buttons) drop();
    mouse = [e.clientX, e.clientY];
    if (!away() && !hero.classList.contains("is-afloat") && far(mouse, home) < r * NEAR) bob();
    wakeUp();
  });
  on(document.documentElement, "pointerleave", () => {
    mouse = null;
    wakeUp();
  });

  return {
    /**
     * Once the page stands: it floats in from over the window, which shows that it moves, and so can be moved. Reduced
     * motion: it is just there. Throws as `mount` does. @param {boolean} [here] the page before had it: it bobs on at home
     */
    enter(here = false) {
      try {
        if (!settle() || calm) return;
        if (here) {
          hero.animate({ opacity: [0, 1] }, morph());
          return void bob();
        }
        hero.classList.add("is-out");
        const ms = 2800;
        sail([[home[0] - 48, -r - 24], home], ms, (t) => 1 - (1 - t) ** 3.2, -24);
        // Its fall barely moves in its last stretch: the bob starts there, so it flows on and never stops dead first.
        setTimeout(() => {
          if (!puck) hero.classList.add("is-afloat");
        }, ms * 0.6);
      } catch (error) {
        quit();
        throw error;
      }
    },
    /** The card changes by it: it is pushed on, or where a box now stands on it, steps out from under. */
    makeWay: safe(() => {
      if (!puck || trip.length || !away()) return;
      // Held, the frames may have stopped: they look again.
      if (grip) return roused();
      survey();
      if (puck.deep(around) > r * 0.4) {
        const was = hero.style.transform;
        puck.free(around);
        paint();
        if (!calm) hero.animate([{ transform: was }, { transform: hero.style.transform }], morph());
      }
      roused();
    }),
  };
}
