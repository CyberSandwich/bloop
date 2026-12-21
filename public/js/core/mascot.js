// The mark, afloat beside the card: it floats in, bobs for about 9 s and rests; the eyes follow the pointer always. A
// pointer that moves near it, a tap or a drag wakes it; dragged it is thrown and drifts home. Decorative (the host is
// aria-hidden, nothing here is focusable), and a drag changes nothing else on the page. Loaded lazily, after first paint.
// Every picture is drawn once and from then on only moved, turned, stretched or faded, which the browser does alone:
// the one frame callback runs while it is held, thrown or its eyes are still catching up, never at rest.
import { timing } from "./motion.js";
import { Puck } from "./puck.js";
import { still } from "./still.js";
import { el, icon } from "./ui.js";

/** The ring's outline, as a share of the drawing's half width. */
const SHARE = 11.56 / 12;
/** How long it lies there, once its throw is spent, before it sets out for home. */
const HOME_WAIT_S = 0.25;
/** The trail's dots: the grid, a dot, the strongest one afloat and in a print. */
const DOT = { GAP: 12, SIZE: 1.4, PEAK: 0.4, PRINT: 0.2 };
/**
 * The prints it leaves as it moves: how many at most, how far apart in radii, how long each takes to fade. Close and
 * faint, so where they overlap they blend into one tail; enough of them that a fast throw rarely reuses one still showing.
 */
const PRINT = { MOST: 24, APART: 0.25, FADE_MS: 1400 };
/** How far the eyes go, as a share of the drawing's width, and how long they take to close most of the gap. */
const LOOK = { REACH: 270 / 1880, REST: 196 / 1880, LAG_S: 0.05 };
/** A pointer this many radii from its middle wakes it. */
const NEAR = 2;

/** The mark (favicon.svg) in the 24 grid, as two layers, so a look moves one and redraws nothing. */
const ring = () => {
  const svg = icon([
    ["circle", { cx: "12", cy: "12", r: "11.56", fill: "currentColor", stroke: "none" }],
    ["circle", { class: "m-in", cx: "12", cy: "12", r: "9", stroke: "none" }],
  ]);
  svg.classList.add("m-ring");
  return svg;
};
const eyes = () => {
  const svg = icon([["path", { d: "M12 10V14M17 10V14", "stroke-width": "2.55" }]]);
  svg.classList.add("m-eyes");
  return svg;
};

/** @typedef {[number, number]} Pt */
/**
 * @typedef {{ el: Element, less?: number }} Thing what it may not cover, less so many px at its foot
 * @param {HTMLElement} host the page's box for it, laid out and sized by the page; it is aria-hidden
 * @param {{ things: () => Thing[], changing: () => boolean }} page `changing`: the things are moving now
 */
export function mount(host, { things, changing }) {
  const prints = Array.from({ length: PRINT.MOST }, () => ({
    el: el("canvas", { class: "m-print", "aria-hidden": "true" }),
    run: /** @type {Animation | null} */ (null),
  }));
  const wakes = ["m-wake is-below", "m-wake is-above"].map((c) => el("canvas", { class: c }));
  const eye = eyes();
  const body = el("div", { class: "m-body" }, [ring()]);
  const roll = el("div", { class: "m-roll" }, [body, eye]);
  const float = el("div", { class: "m-float" }, [roll]);
  const hero = el("div", { class: "m-hero" }, [...wakes, float]);
  host.setAttribute("aria-hidden", "true");
  host.classList.add("mascot");
  host.append(...prints.map(({ el }) => el), hero);

  /** @type {Pt} */
  let home = [0, 0];
  let r = 0;
  /** @type {import("./puck.js").Box[]} */
  let boxes = [];
  /** @type {Pt} */
  let room = [0, 0];
  /** @type {Puck | null} */
  let puck = null;
  /** @type {Pt | null} */
  let grip = null;
  /** @type {Pt} */
  let pointer = [0, 0];
  /** @type {Pt | null} */
  let mouse = null;
  /** @type {Pt} */
  let look = [LOOK.REST, 0];
  /** Where it left its last print, and which is next: the oldest. @type {Pt} */
  let last = [0, 0];
  let next = 0;
  let inked = false;
  let frame = 0;
  let seen = 0;
  let quiet = 0;
  /** @type {Animation[]} */
  let trip = [];

  const away = () => hero.classList.contains("is-out");
  /** @returns {Pt} */
  const at = () => (puck && away() ? [puck.x, puck.y] : home);
  /** @param {Pt} p @param {Pt} q */
  const far = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  /** @param {Pt} p @param {Pt} q @param {number} t @returns {Pt} */
  const mix = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];

  /**
   * One disc of dots, the same on each canvas. At one pixel a point: small and faint, they look no sharper at more,
   * and would take four times the memory. The ink is the canvas's own color (mascot.css: a token).
   * @param {HTMLCanvasElement[]} canvases @param {(x: number, out: number) => number} light
   */
  function draw(canvases, light) {
    const [first] = canvases;
    const ink = getComputedStyle(/** @type {Element} */ (wakes[0])).color;
    // Whole steps of the grid, so that prints laid on the page's grid share their dots.
    const half = Math.ceil(r / DOT.GAP) * DOT.GAP;
    for (const canvas of canvases) {
      canvas.width = canvas.height = 2 * half;
      const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
      if (canvas !== first) {
        ctx.drawImage(/** @type {HTMLCanvasElement} */ (first), 0, 0);
        continue;
      }
      ctx.fillStyle = ink;
      for (let y = DOT.GAP / 2 - half; y < half; y += DOT.GAP)
        for (let x = DOT.GAP / 2 - half; x < half; x += DOT.GAP) {
          const out = Math.hypot(x, y) / (r - 2 * DOT.SIZE);
          if (out > 1) continue;
          ctx.globalAlpha = light(x / r, out);
          ctx.beginPath();
          ctx.arc(x + half, y + half, DOT.SIZE, 0, 2 * Math.PI);
          ctx.fill();
        }
    }
  }
  /** The prints hold their dots only while it is out: home again, once the last has faded, they give the memory back. */
  function dryUp() {
    const latest = prints[(next + prints.length - 1) % prints.length];
    latest?.run?.finished.then(
      () => {
        if (away()) return;
        for (const { el } of prints) el.width = el.height = 0;
        inked = false;
      },
      () => {},
    );
  }
  /** Leaves a print under it, on the page's own grid: it stays there and fades, by the browser alone. @param {Pt} p @param {number} [delay] */
  function print(p, delay = 0) {
    if (!inked) {
      draw(
        prints.map(({ el }) => el),
        (_, out) => DOT.PRINT * (1 - out ** 2) ** 2,
      );
      inked = true;
    }
    const one = /** @type {(typeof prints)[number]} */ (prints[next]);
    next = (next + 1) % prints.length;
    const half = Math.ceil(r / DOT.GAP) * DOT.GAP;
    const [left, top] = [p[0], p[1]].map((v) => Math.round((v - half) / DOT.GAP) * DOT.GAP);
    one.el.style.transform = `translate(${left}px, ${top}px)`;
    // One fade each, played again: making one anew costs far more.
    one.run ??= one.el.animate({ opacity: [1, 0] }, { duration: PRINT.FADE_MS, easing: "ease-in-out" });
    one.run.effect?.updateTiming({ delay });
    one.run.currentTime = 0;
    one.run.play();
  }
  /** The prints between the last one and here. @param {number} x @param {number} y */
  function track(x, y) {
    const apart = r * PRINT.APART;
    const gap = far([x, y], last);
    const count = Math.floor(gap / apart);
    if (!count) return;
    const from = last;
    const step = (/** @type {number} */ i) => mix(from, [x, y], (i * apart) / gap);
    for (let i = Math.max(1, count - PRINT.MOST + 1); i <= count; i++) print(step(i));
    last = step(count);
  }
  /** Those a trip has yet to leave, when it is cut short. @param {boolean} [all] */
  function unprint(all = false) {
    for (const { run } of prints) {
      if (run && (all || Number(run.currentTime) < Number(run.effect?.getTiming().delay))) run.cancel();
    }
  }
  /** Reads the page: as it starts and while the card changes, since it makes the browser lay the page out. */
  function survey() {
    const { left, top, width, height } = hero.getBoundingClientRect();
    /** @type {Pt} */
    const off = away() && puck ? [puck.x - home[0], puck.y - home[1]] : [0, 0];
    home = [left + width / 2 - off[0], top + height / 2 - off[1]];
    room = [innerWidth, innerHeight];
    boxes = things()
      .filter(({ el }) => /** @type {HTMLElement} */ (el).offsetWidth)
      .map(({ el, less = 0 }) => {
        const box = el.getBoundingClientRect();
        const foot = box.bottom - less;
        const corner = Math.min(Number.parseFloat(getComputedStyle(el).borderTopLeftRadius), (foot - box.top) / 2);
        return {
          left: box.left + corner,
          top: box.top + corner,
          right: box.right - corner,
          bottom: foot - corner,
          corner,
        };
      });
  }
  /** Measures it at home, and draws its dots for that size. */
  function settle() {
    if (!hero.offsetWidth) return false;
    const wide = (hero.offsetWidth / 2) * SHARE;
    if (Math.abs(wide - r) > 0.5) {
      r = wide;
      draw(wakes, (x) => DOT.PEAK * (1 - 0.8 * x ** 2));
      inked = false;
    }
    survey();
    return true;
  }

  /** @param {number} x @param {number} y */
  const place = (x, y) => `translate(${(x - home[0]).toFixed(1)}px, ${(y - home[1]).toFixed(1)}px)`;
  function paint() {
    if (!puck) return;
    hero.style.transform = place(puck.x, puck.y);
    const [p, q, s] = puck.shape().map((v) => v.toFixed(4));
    body.style.transform = `matrix(${p}, ${q}, ${q}, ${s}, 0, 0)`;
  }
  /** The eyes: toward the pointer, or the way it is going. They come a little late, and give way with the body. @param {number} s */
  function gaze(s) {
    /** @type {Pt} */
    let to = [LOOK.REST, 0];
    const fast = puck && away() ? Math.hypot(puck.ux, puck.uy) : 0;
    if (puck && fast > 150) {
      const pull = (LOOK.REACH * Math.min(1, fast / 900)) / fast;
      to = [puck.ux * pull, puck.uy * pull];
    } else if (mouse && !grip) {
      const [x, y] = at();
      const [dx, dy] = [mouse[0] - x, mouse[1] - y];
      const pull = LOOK.REACH / Math.max(Math.hypot(dx, dy), r);
      to = [dx * pull, dy * pull];
    }
    // Reduced motion: no lag, they simply look.
    const step = still() ? 1 : 1 - Math.exp(-s / LOOK.LAG_S);
    look = [look[0] + (to[0] - look[0]) * step, look[1] + (to[1] - look[1]) * step];
    const near = Math.hypot(to[0] - look[0], to[1] - look[1]) < 0.0006;
    if (near) look = to;
    const [p, q, d] = puck && away() ? puck.shape() : /** @type {import("./puck.js").Trio} */ ([1, 0, 1]);
    const half = (/** @type {number} */ v) => (1 + (v - 1) * 0.6).toFixed(3);
    const skew = (q * 0.6).toFixed(3);
    eye.style.transform = `matrix(${half(p)}, ${skew}, ${skew}, ${half(d)}, 0, 0) translate(${((look[0] - LOOK.REST) * 100).toFixed(2)}%, ${(look[1] * 100).toFixed(2)}%)`;
    return near;
  }

  /** One frame, for as long as anything moves by script; then none. @param {number} now */
  function tick(now) {
    const s = Math.min(Math.max(now - seen, 0), 50) / 1000;
    seen = now;
    let busy = false;
    if (puck && away() && !trip.length) {
      if (changing()) survey();
      const hand = grip && { x: pointer[0] - grip[0], y: pointer[1] - grip[1] };
      puck.run(s, { boxes, room }, hand);
      paint();
      if (!still()) track(puck.x, puck.y);
      quiet = !grip && puck.spent() && !changing() ? quiet + s : 0;
      busy = quiet < HOME_WAIT_S;
      if (!busy) goHome();
    }
    const looked = gaze(s);
    frame = busy || !looked ? requestAnimationFrame(tick) : 0;
  }
  const wakeUp = () => {
    if (frame) return;
    seen = performance.now();
    frame = requestAnimationFrame(tick);
  };
  const roused = () => {
    quiet = 0;
    wakeUp();
  };
  /** Afloat for its --afloat (mascot.css ends it and clears the class); reduced motion: it simply lies there. */
  const bob = () => hero.classList.toggle("is-afloat", !still() && !away());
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
    const apart = Math.max(r * PRINT.APART, total / PRINT.MOST);
    spots.reduce((left, spot, i) => {
      if (i && far(left, spot) < apart) return left;
      print(spot, (i / N) * ms);
      return spot;
    }, spots[0] ?? home);
    run.finished.then(land, () => {});
  }
  /** @param {number} t */
  const smooth = (t) => t * t * t * (t * (6 * t - 15) + 10);
  /** Home by the shortest way that keeps off the card: straight, or round one or two of its corners. @param {boolean} [quick] */
  function goHome(quick = false) {
    if (!puck || grip || trip.length || !away()) return;
    if (still()) return land();
    survey();
    /** @param {(b: import("./puck.js").Box) => number} pick @param {(...v: number[]) => number} f */
    const side = (pick, f) => f(...boxes.map(pick));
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
    ]).filter(([, v]) => v < top || v < room[1] - r || y > foot);
    // Round two corners only along one side of the card.
    const pairs = corners.flatMap((c) =>
      corners.filter((d) => d !== c && (d[0] === c[0] || d[1] === c[1])).map((d) => [c, d]),
    );
    const ways = [[], ...corners.map((c) => [c]), ...pairs].map((w) => /** @type {Pt[]} */ ([[x, y], ...w, home]));
    const by = ways.filter(clear).sort((a, b) => length(a) - length(b))[0] ?? [[x, y], home];
    const long = length(by);
    // Round again as it sets out.
    body.animate([{ transform: body.style.transform }, { transform: "none" }], timing("--dur-morph", "--ease-morph"));
    body.style.transform = "";
    sail(by, quick ? 500 + long * 0.4 : 900 + long * 0.5, smooth);
  }

  hero.addEventListener("pointerdown", (e) => {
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
      puck.free({ boxes, room });
      last = [puck.x, puck.y];
      hero.classList.remove("is-afloat");
      hero.classList.add("is-out");
      if (!still())
        for (const [n, transform] of bobbing)
          n.animate([{ transform }, { transform: "none" }], timing("--dur-morph", "--ease-morph"));
    } else survey();
    pointer = [e.clientX, e.clientY];
    grip = [pointer[0] - puck.x, pointer[1] - puck.y];
    hero.classList.add("is-held");
    roused();
  });
  hero.addEventListener("pointermove", (e) => {
    if (grip) pointer = [e.clientX, e.clientY];
  });
  const drop = () => {
    if (!grip || !puck) return;
    grip = null;
    hero.classList.remove("is-held");
    if (still()) puck.vx = puck.vy = 0;
    roused();
  };
  hero.addEventListener("pointerup", drop);
  hero.addEventListener("pointercancel", drop);
  hero.addEventListener("dblclick", () => goHome(true));
  // The bob has run its course: it lies level where it was.
  hero.addEventListener("animationend", (e) => {
    if (e.animationName === "m-bob") hero.classList.remove("is-afloat");
  });
  addEventListener("resize", () => {
    unprint(true);
    land();
    settle();
  });
  document.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType !== "mouse" || !r) return;
      mouse = [e.clientX, e.clientY];
      if (!away() && !hero.classList.contains("is-afloat") && far(mouse, home) < r * NEAR) bob();
      wakeUp();
    },
    { passive: true },
  );
  document.documentElement.addEventListener("pointerleave", () => {
    mouse = null;
    if (r) wakeUp();
  });

  return {
    /** Once the page stands: it floats in from over the window, which shows that it moves, and so can be moved. Reduced motion: it is just there. */
    enter() {
      if (!settle() || still()) return;
      hero.classList.add("is-out");
      const ms = 2800;
      sail([[home[0] - 48, -r - 24], home], ms, (t) => 1 - (1 - t) ** 3.2, -24);
      // Its fall barely moves in its last stretch: the bob starts there, so it flows on and never stops dead first.
      setTimeout(() => {
        if (!puck) hero.classList.add("is-afloat");
      }, ms * 0.6);
    },
    /** The card changes by it: it is pushed on, or where a box now stands on it, steps out from under. */
    makeWay() {
      if (!puck || grip || trip.length || !away()) return;
      survey();
      if (puck.deep({ boxes, room }) > r * 0.4) {
        const was = hero.style.transform;
        puck.free({ boxes, room });
        paint();
        if (!still())
          hero.animate(
            [{ transform: was }, { transform: hero.style.transform }],
            timing("--dur-morph", "--ease-morph"),
          );
      }
      roused();
    },
  };
}
