// The carousel gesture of the room screen's viewer and the phone's preview: the page follows the finger, mouse or
// trackpad with its neighbour beside it, and a release past a quarter of the width, or a flick, finishes the turn.
// Pointer Events and transform only; the surface keeps its own render and is told the step once the slide has landed.

// Under reduced motion a step is made at once; a drag still tracks.
import { ms, still, token } from "./still.js";

/** Past this share of the width a release commits; a quicker flick commits from any distance. */
const COMMIT = 0.25;
const FLICK_PX_MS = 0.5;
/** Sideways travel before a press is a drag and not a tap. */
const SLOP = 8;
/** How much of a drag toward a missing page follows the finger. */
const RESIST = 0.3;
/** A step not yet shown (a phone's round trip) holds the landed slide this long before it springs back. */
const HOLD_MS = 1500;
/** The quiet after the last wheel event that ends a trackpad swipe; its inertia tail has no gap. */
const WHEEL_QUIET_MS = 150;
/** The space between a slide and its neighbour while they move. */
const GAP = 16;

/**
 * Whether a release steps, and which way: past COMMIT of the width or a flick, and only where a page lies that way.
 * @param {number} dx the drag's travel, left negative
 * @param {number} velocity px per ms, left negative
 * @param {number} width
 * @param {(dir: number) => boolean} can
 * @returns {-1 | 0 | 1}
 */
export function decide(dx, velocity, width, can) {
  const dir = dx < 0 ? 1 : -1;
  const far = Math.abs(dx) > COMMIT * width;
  const flick = Math.abs(velocity) > FLICK_PX_MS && Math.sign(velocity) === Math.sign(dx);
  return dx !== 0 && (far || flick) && can(dir) ? dir : 0;
}

/**
 * @param {HTMLElement} host takes the pointer and the wheel
 * @param {object} o
 * @param {HTMLElement} [o.box] what is measured and clips the slides while they move; the host by default
 * @param {() => HTMLElement | null} o.face the picture or canvas on show; null where nothing swipes
 * @param {(dir: number) => HTMLElement | null} o.ghost the neighbour that way, a picture or canvas to lay beside it
 * @param {(dir: number) => boolean} o.can whether a page lies that way
 * @param {(dir: number) => void} o.step makes the step, once the slide has landed
 * @param {AbortSignal} [o.signal] removes the document listeners, for a host that goes away (a sheet)
 * @returns {{go: (dir: number, run?: () => void) => void, dragged: () => boolean, busy: () => boolean}} `go` steps with the slide
 *   animation, running `run` (the step by default) when it lands
 */
export function swipe(host, { box = host, face, ghost, can, step, signal }) {
  /** @type {{x: number, y: number, id: number, vx: number, t: number, x1: number, live: boolean} | null} */
  let press = null;
  /** The slide moving now, its neighbour, where the finger has taken it, and what ends it. */
  /** @type {{face: HTMLElement, mate: HTMLElement | null, node: HTMLElement | null, dir: number, at: number, unit: number, done: () => void} | null} */
  let move = null;
  let swiped = false;
  let hold = 0;
  let wheel = { on: false, sum: 0, timer: 0, locked: false };

  /** The slide's width, which a drag is measured against. */
  const width = () => face()?.offsetWidth || box.clientWidth;

  /** Puts everything back where the render left it. */
  function settle() {
    clearTimeout(hold);
    if (!move) return;
    for (const n of [move.face, move.mate]) {
      for (const a of n?.getAnimations() ?? []) a.cancel();
      n?.style.removeProperty("transform");
      n?.style.removeProperty("will-change");
    }
    move.node?.remove();
    box.classList.remove("swiping");
    move = null;
  }

  /** Ends a turn still sliding at once (so a key held down steps every time), then clears the last one's hold. */
  function reset() {
    if (move) {
      const { done } = move;
      move.done = () => {};
      for (const n of [move.face, move.mate]) for (const a of n?.getAnimations() ?? []) a.finish();
      done();
    }
    settle();
  }

  /** Takes the slide to `at` px; the neighbour on the side of `dir` comes in beside it. */
  function track(/** @type {number} */ dir, /** @type {number} */ at) {
    if (move && move.dir !== dir) settle();
    if (!move) {
      const f = face();
      if (!f) return;
      const node = ghost(dir);
      const mate =
        node &&
        /** @type {HTMLElement | null} */ (node.localName === "picture" ? node.querySelector("img, canvas") : node);
      if (node) {
        // The neighbour is the slide's own box, whatever its page's shape.
        mate?.style.setProperty("width", `${f.offsetWidth}px`);
        mate?.style.setProperty("height", `${f.offsetHeight}px`);
        node.classList.add("ghost");
        // Neither the surface's own queries for the slide on show nor a screen reader take it for one.
        node.inert = true;
        (f.closest("picture") ?? f).after(node);
      }
      // A slide still carrying an earlier turn's animation would ignore the inline transform.
      for (const n of [f, mate]) for (const a of n?.getAnimations() ?? []) a.cancel();
      box.classList.add("swiping");
      move = {
        face: f,
        mate,
        node,
        dir,
        at,
        unit: f.offsetWidth + GAP,
        done: () => {},
      };
      for (const n of [f, mate]) n?.style.setProperty("will-change", "transform");
    }
    move.at = at;
    move.face.style.transform = `translateX(${at}px)`;
    if (move.mate) move.mate.style.transform = `translateX(${at + dir * move.unit}px)`;
  }

  /** Finishes the turn (`dir` set) or springs back (0), then runs `after` for a turn. */
  function release(/** @type {number} */ dir, /** @type {() => void} */ after) {
    if (!move) return;
    const { face: f, mate, at, dir: side, unit: w } = move;
    const to = -dir * w;
    const finish = () => {
      if (move) move.done = () => {};
      if (!dir) return settle();
      after();
      // The surface repaints on the step, which replaces both. A slide left standing is put back at once (the
      // surface may keep its page and show it again); one whose repaint is still on its way waits for it.
      if (f.isConnected) hold = window.setTimeout(settle, HOLD_MS);
      else settle();
    };
    if (still() || at === to) {
      f.style.transform = `translateX(${to}px)`;
      if (mate) mate.style.transform = "translateX(0)";
      return finish();
    }
    const timing = {
      duration: ms("--dur-in") * (Math.abs(to - at) / w),
      easing: token("--ease-out"),
    };
    const runs = [];
    for (const [n, from, end] of /** @type {const} */ ([
      [f, at, to],
      [mate, at + side * w, dir ? 0 : side * w],
    ]))
      if (n) runs.push(n.animate({ transform: [`translateX(${from}px)`, `translateX(${end}px)`] }, timing));
    move.done = finish;
    Promise.all(runs.map((r) => r.finished)).then(
      () => {
        if (move?.face !== f) return;
        // No fill: a finished animation left on a node (the viewer reuses its canvases) would pin it in place for good.
        f.style.transform = `translateX(${to}px)`;
        if (mate) mate.style.transform = `translateX(${dir ? 0 : side * w}px)`;
        move.done();
      },
      () => {},
    );
  }

  /** Follows the pointer; the first sideways travel past SLOP makes it a drag. */
  function follow(/** @type {PointerEvent} */ e) {
    if (!press || e.pointerId !== press.id) return;
    const dx = e.clientX - press.x;
    if (!press.live) {
      const dy = Math.abs(e.clientY - press.y);
      if (dy > SLOP && dy > Math.abs(dx)) {
        press = null;
        return;
      }
      if (Math.abs(dx) < SLOP) return;
      // Only a drag ends the turn still running: a tap must reach its click on the button the turn's repaint would replace.
      reset();
      press.live = true;
    }
    const dt = e.timeStamp - press.t;
    if (dt > 0 && e.clientX !== press.x1) press.vx = 0.3 * ((e.clientX - press.x1) / dt) + 0.7 * press.vx;
    press.x1 = e.clientX;
    press.t = e.timeStamp;
    const dir = dx < 0 ? 1 : -1;
    track(dir, can(dir) ? dx : dx * RESIST);
  }

  host.addEventListener("pointerdown", (e) => {
    swiped = false;
    if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0) || !face()) return;
    press = {
      x: e.clientX,
      y: e.clientY,
      id: e.pointerId,
      vx: 0,
      t: e.timeStamp,
      x1: e.clientX,
      live: false,
    };
  });
  // On the document in the capture phase, not pointer capture: a drag that leaves the host still ends, nothing can fail
  // or retarget, and the host's own pointerup listeners see the drag already ended.
  document.addEventListener("pointermove", follow, { capture: true, signal });
  document.addEventListener(
    "pointerup",
    (e) => {
      if (!press || e.pointerId !== press.id) return;
      follow(e);
      const { live, x, vx } = press;
      press = null;
      if (!live) return;
      swiped = true;
      const to = decide(e.clientX - x, vx, width(), can);
      release(to, () => step(to));
    },
    { capture: true, signal },
  );
  document.addEventListener(
    "pointercancel",
    () => {
      press = null;
      release(0, () => {});
    },
    { capture: true, signal },
  );
  // A drag of a picture would otherwise become the browser's own.
  host.addEventListener("dragstart", (e) => e.preventDefault());
  // The click that ends a drag is no tap.
  host.addEventListener(
    "click",
    (e) => {
      if (swiped) {
        e.stopPropagation();
        e.preventDefault();
      }
      swiped = false;
    },
    true,
  );

  // A trackpad's two-finger swipe arrives as wheel events carrying the finger's travel.
  host.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || Math.abs(e.deltaX) <= Math.abs(e.deltaY) || !face() || !(can(1) || can(-1))) return;
      e.preventDefault();
      clearTimeout(wheel.timer);
      wheel.timer = window.setTimeout(() => {
        if (!wheel.locked) release(0, () => {});
        wheel = { on: false, sum: 0, timer: 0, locked: false };
      }, WHEEL_QUIET_MS);
      if (wheel.locked) return;
      if (!wheel.on) {
        wheel.on = true;
        reset();
      }
      wheel.sum -= e.deltaX;
      const dir = wheel.sum < 0 ? 1 : -1;
      track(dir, can(dir) ? wheel.sum : wheel.sum * RESIST);
      const to = decide(wheel.sum, 0, width(), can);
      if (!to) return;
      wheel.locked = true;
      release(to, () => step(to));
    },
    { passive: false },
  );

  return {
    go(dir, run) {
      // Only the caller's own `run` may act where no page lies that way (a build, the remote's own step).
      if (!run && !can(dir)) return;
      reset();
      if (!run) run = () => step(dir);
      if (still() || !face() || !can(dir)) return run();
      track(dir, 0);
      release(dir, run);
    },
    dragged: () => swiped,
    busy: () => !!move,
  };
}
