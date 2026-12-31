// The carousel gesture of the room screen's viewer and the phone's preview: the page follows the finger, mouse or
// trackpad with its neighbour beside it, or under it where its pages go down, and a release past a quarter of its size, or a
// flick, finishes the turn.
// Pointer Events and transform only; the surface keeps its own render and is told the step once the slide has landed
// (and, if it asks, at the release, before the slide moves on).

// Under reduced motion a step is made at once; a drag still tracks.
import { ms, still, token } from "./still.js";

/** Past this share of the width a release commits; a quicker flick commits from any distance. */
const COMMIT = 0.25;
const FLICK_PX_MS = 0.5;
/** Travel along the pages before a press is a drag and not a tap. */
const SLOP = 8;
/** A drag that has stood still this long rests. */
const REST_MS = 100;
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
function decide(dx, velocity, width, can) {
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
 * @param {(dir: number) => void} [o.commit] a drag or wheel turn is decided, told before the slide moves on
 * @param {() => boolean} [o.down] the pages go down: asked as each turn begins; a gesture across turns them too, its own way. Only across by default
 * @param {(dir: number) => boolean} [o.holds] the page is larger than its room and still scrolls that way: a gesture begun there scrolls it, and only one begun at its end turns
 * @param {(dir: number, drawn: boolean) => number} [o.rest] where the neighbour's top comes to rest, px under the slide's, as a turn down or up sets off; `drawn`: by a gesture
 * @param {() => boolean} [o.moves] the surface moves its own pages (a deck's transitions): nothing follows the drag, its release steps
 * @returns {{go: (dir: number, run?: () => void, now?: () => void, falling?: boolean) => void, dragged: () => boolean, busy: () => boolean}} `go` steps with the slide
 *   animation, running `run` (the step by default) when it lands; `now` runs as it sets off;
 *   `falling`: this turn goes down or across, whichever way the pages go
 */
export function swipe(
  host,
  {
    box = host,
    face,
    ghost,
    can,
    step,
    commit,
    down = () => false,
    holds = () => false,
    rest = () => 0,
    moves = () => false,
  },
) {
  /** The press: where it began, there along the pages once it is a drag, its speed, when and where it last moved, and the way it set off. @type {{x: number, y: number, at: number, id: number, speed: number, t: number, last: number, way: number, live: boolean} | null} */
  let press = null;
  /** The slide moving now, its neighbour, where the finger has taken it, and what ends it. */
  /** @type {{face: HTMLElement, mate: HTMLElement | null, node: HTMLElement | null, dir: number, at: number, unit: number, turning?: boolean, done: () => void} | null} */
  let move = null;
  let swiped = false;
  /** The way the pages go in the turn at hand. */
  let falls = false;
  const along = (/** @type {PointerEvent} */ e) => (falls ? e.clientY : e.clientX);
  const shift = (/** @type {number} */ px) => `translate${falls ? "Y" : "X"}(${px}px)`;
  let hold = 0;
  /** `free`: the page itself scrolls until the wheel is quiet, so that its last push does not turn it. */
  let wheel = { on: false, sum: 0, timer: 0, locked: false, free: false };

  /** The slide's size along the pages, which a drag is measured against. */
  const size = () => (falls ? face()?.offsetHeight || box.clientHeight : face()?.offsetWidth || box.clientWidth);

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
      const f = moves() ? null : face();
      if (!f) return;
      // Past either end there is no neighbour: the slide gives a little, alone.
      const node = can(dir) ? ghost(dir) : null;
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
        unit: (falls ? f.offsetHeight : f.offsetWidth) + GAP,
        done: () => {},
      };
      for (const n of [f, mate]) n?.style.setProperty("will-change", "transform");
    }
    move.at = at;
    move.face.style.transform = shift(at);
    if (move.mate) move.mate.style.transform = shift(at + dir * move.unit);
  }

  /** Finishes the turn (`dir` set) or springs back (0), then runs `after` for a turn. */
  function release(/** @type {number} */ dir, /** @type {() => void} */ after, drawn = false) {
    // A spring-back (a canceled pointer, a quiet wheel) never undoes a turn already decided.
    if (!move || (!dir && move.turning)) return;
    move.turning = !!dir;
    const { face: f, mate, at, dir: side, unit: w } = move;
    const to = (dir && falls ? rest(dir, drawn) : 0) - dir * w;
    const landed = to + side * w;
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
      f.style.transform = shift(to);
      if (mate) mate.style.transform = shift(landed);
      return finish();
    }
    const timing = {
      duration: ms("--dur-in") * (Math.abs(to - at) / w),
      easing: token("--ease-out"),
    };
    const runs = [];
    for (const [n, from, end] of /** @type {const} */ ([
      [f, at, to],
      [mate, at + side * w, landed],
    ]))
      if (n) runs.push(n.animate({ transform: [shift(from), shift(end)] }, timing));
    move.done = finish;
    Promise.all(runs.map((r) => r.finished)).then(
      () => {
        if (move?.face !== f) return;
        // No fill: a finished animation left on a node (the viewer reuses its canvases) would pin it in place for good.
        f.style.transform = shift(to);
        if (mate) mate.style.transform = shift(landed);
        move.done();
      },
      () => {},
    );
  }

  /** What a drag or wheel turn decided: the slide finishes it, or, where the surface moves its own pages, the step alone. */
  function end(/** @type {-1 | 0 | 1} */ to) {
    if (to && move) commit?.(to);
    if (to && !move && moves()) return step(to);
    release(to, () => step(to), true);
  }

  /** Follows the pointer; the first travel along the pages past SLOP makes it a drag. */
  function follow(/** @type {PointerEvent} */ e) {
    if (!press || e.pointerId !== press.id) return;
    if (!press.live) {
      const [aside, tall] = [Math.abs(e.clientX - press.x), Math.abs(e.clientY - press.y)];
      if (Math.max(aside, tall) < SLOP) return;
      if (tall > aside && (!down() || holds(e.clientY < press.y ? 1 : -1))) {
        press = null;
        return;
      }
      // Only a drag ends the turn still running: a tap must reach its click on the button the turn's repaint would replace.
      reset();
      falls = tall > aside;
      press.live = true;
      press.at = press.last = falls ? press.y : press.x;
    }
    const dx = along(e) - press.at;
    const dt = e.timeStamp - press.t;
    press.way ||= Math.sign(dx);
    if (dt > 0 && along(e) !== press.last) {
      // What it did before a rest is no part of its speed.
      const old = dt < REST_MS ? 0.7 : 0;
      press.speed = (1 - old) * ((along(e) - press.last) / dt) + old * press.speed;
      press.last = along(e);
      press.t = e.timeStamp;
    }
    const dir = dx < 0 ? 1 : -1;
    track(dir, can(dir) ? dx : dx * RESIST);
  }

  host.addEventListener("pointerdown", (e) => {
    swiped = false;
    if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0) || !face()) return;
    press = {
      x: e.clientX,
      y: e.clientY,
      at: 0,
      id: e.pointerId,
      speed: 0,
      t: e.timeStamp,
      last: 0,
      way: 0,
      live: false,
    };
  });
  // On the document in the capture phase, not pointer capture: a drag that leaves the host still ends, nothing can fail
  // or retarget, and the host's own pointerup listeners see the drag already ended.
  document.addEventListener("pointermove", follow, true);
  document.addEventListener(
    "pointerup",
    (e) => {
      if (!press || e.pointerId !== press.id) return;
      follow(e);
      const { live, at, speed, t, way } = press;
      press = null;
      if (!live) return;
      swiped = true;
      const dx = along(e) - at;
      // Neither a drag that rested before the release nor one taken back past its start is a flick.
      const flick = e.timeStamp - t < REST_MS && Math.sign(dx) === way;
      end(decide(dx, flick ? speed : 0, size(), can));
    },
    true,
  );
  document.addEventListener(
    "pointercancel",
    () => {
      press = null;
      release(0, () => {});
    },
    true,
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
      const tall = wheel.on ? falls : down() && Math.abs(e.deltaY) > Math.abs(e.deltaX);
      const [by, aside] = tall ? [e.deltaY, e.deltaX] : [e.deltaX, e.deltaY];
      if (e.ctrlKey || Math.abs(by) <= Math.abs(aside) || !face() || !(can(1) || can(-1))) return;
      wheel.free ||= !wheel.on && tall && holds(by > 0 ? 1 : -1);
      if (!wheel.free) e.preventDefault();
      clearTimeout(wheel.timer);
      wheel.timer = window.setTimeout(() => {
        if (!wheel.locked) release(0, () => {});
        wheel = { on: false, sum: 0, timer: 0, locked: false, free: false };
      }, WHEEL_QUIET_MS);
      if (wheel.locked || wheel.free) return;
      if (!wheel.on) {
        wheel.on = true;
        reset();
        falls = tall;
      }
      wheel.sum -= by;
      const dir = wheel.sum < 0 ? 1 : -1;
      track(dir, can(dir) ? wheel.sum : wheel.sum * RESIST);
      const to = decide(wheel.sum, 0, size(), can);
      if (!to) return;
      wheel.locked = true;
      end(to);
    },
    { passive: false },
  );

  return {
    go(dir, run, now, falling = down()) {
      // Only the caller's own `run` may act where no page lies that way (a build, the remote's own step).
      if (!run && !can(dir)) return;
      reset();
      falls = falling;
      now?.();
      if (!run) run = () => step(dir);
      if (still() || moves() || !face() || !can(dir)) return run();
      track(dir, 0);
      release(dir, run);
    },
    dragged: () => swiped,
    busy: () => !!move,
  };
}
