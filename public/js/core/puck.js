// The mark's motion, with no page in it, so it can be tested alone.
// Where it is comes first: a soft ball, which what it meets pushes back like a spring, down to a hard core. Its shape
// only follows: pressed flat by what is near, stretched by speed, wobbling, and always small enough for the room there
// is. The shape never moves the ball, so the two cannot chase each other, whatever corner it is pushed into.

/** The longest step, in seconds; a slow frame takes several. */
const STEP = 1 / 120;
/** What it meets pushes back: how hard, and how much of a bounce is lost, thrown and held. */
const PUSH = 30;
const LOSS = 0.14;
const HELD = 0.7;
/** The hard core, in radii: as flat as it goes. */
const CORE = 0.68;
/** The wobble: how fast, how soon it dies, how much of a squash it takes up, the most of it. */
const WOBBLE = 24;
const CALM = 0.22;
const TAKES = 0.5;
const MOST = 0.4;
/** Stretch for each px a second, and the most. */
const STRETCH = 1 / 11000;
const LONG = 0.2;
/** How fast it follows a hand, and the furthest in px a hand pulls from: free, as fast as the hand goes; pressed on a
thing, gently, so it slides round it and never whips. */
/** @type {[number, number]} */
const FREE = [110, 6000];
/** @type {[number, number]} */
const ON = [38, 70];
/** How fast a throw slows, and the top speed of one. */
const AIR = 2.2;
const FASTEST = 4200;
/** The hairline round a box. */
const CLEAR = 1;

/** @typedef {{ left: number, top: number, right: number, bottom: number, corner: number }} Box a rounded box, drawn in by its corner */
/** @typedef {{ boxes: Box[], room: [number, number] }} Page the boxes it keeps off, and the window's size */
/** @typedef {[number, number, number]} Trio */
/** @typedef {{ x: number, y: number } | null} Hand where the hand holding it is, if one is */

/** The way out of a box from (x, y), and how far its edge is. @param {Box} box @param {number} x @param {number} y @returns {Trio} */
function out(box, x, y) {
  const dx = x - Math.max(box.left, Math.min(x, box.right));
  const dy = y - Math.max(box.top, Math.min(y, box.bottom));
  const far = Math.hypot(dx, dy);
  if (far) return [dx / far, dy / far, far - box.corner - CLEAR];
  /** @type {Trio[]} */
  const sides = [
    [x - box.left, -1, 0],
    [box.right - x, 1, 0],
    [y - box.top, 0, -1],
    [box.bottom - y, 0, 1],
  ];
  const [by, nx, ny] = sides.reduce((a, b) => (b[0] < a[0] ? b : a));
  return [nx, ny, -by - box.corner - CLEAR];
}

export class Puck {
  /** @type {number} */ x;
  /** @type {number} */ y;
  /** @type {number} */ r;
  // `v` is the speed it is driven at, `u` the speed it goes: held against a thing, not the same.
  // `a` and `b` are the wobble: longer along one line, as much shorter across it. `m` is the shape drawn.
  vx = 0;
  vy = 0;
  ux = 0;
  uy = 0;
  a = 0;
  b = 0;
  va = 0;
  vb = 0;
  /** Its shape as a matrix: [across, skew, down]. @type {Trio} */
  m = [1, 0, 1];
  /** @param {number} x @param {number} y @param {number} r */
  constructor(x, y, r) {
    [this.x, this.y, this.r] = [x, y, r];
  }
  /** The way out of each thing from its middle, and how far that thing is. @param {Page} page @returns {Generator<Trio>} */
  *walls({ boxes, room }) {
    for (const box of boxes) yield out(box, this.x, this.y);
    yield [1, 0, this.x];
    yield [-1, 0, room[0] - this.x];
    yield [0, 1, this.y];
    yield [0, -1, room[1] - this.y];
  }
  /** How far its edge is from its middle, toward (nx, ny). @param {number} nx @param {number} ny */
  edge(nx, ny) {
    const [p, q, s] = this.m;
    return this.r * Math.hypot(p * nx + q * ny, q * nx + s * ny);
  }
  /** How deep things are in it, were it round. @param {Page} page */
  deep(page) {
    let worst = 0;
    for (const [, , far] of this.walls(page)) worst = Math.max(worst, this.r - far);
    return worst;
  }
  /** Moves it out until everything is `keep` away, each push from where the last left it. Its speed into a thing is lost. @param {Page} page @param {number} keep @param {number} [turns] */
  clear(page, keep, turns = 12) {
    for (let turn = 0; turn < turns; turn++) {
      let moved = false;
      for (const [nx, ny, far] of this.walls(page)) {
        const by = keep - far;
        if (by < 0.01) continue;
        moved = true;
        this.x += nx * by;
        this.y += ny * by;
        const into = Math.min(0, this.vx * nx + this.vy * ny);
        this.vx -= into * nx;
        this.vy -= into * ny;
      }
      if (!moved) return;
    }
  }
  /** Steps out from whatever it lies over, round again. @param {Page} page */
  free(page) {
    this.clear(page, this.r, 32);
    this.fit(page);
  }
  speed() {
    return Math.hypot(this.vx, this.vy);
  }
  /** How far its wobble is from the shape it rests in there: round, or flat between two things. @param {Page} page */
  off(page) {
    const [a, b] = this.pressed(page);
    return Math.hypot(this.a - a * TAKES, this.b - b * TAKES);
  }
  /** Slow and nearly in that shape: done with its throw. @param {Page} page */
  spent(page) {
    return this.speed() < 90 && this.off(page) < 0.03;
  }
  /** @param {number} s seconds @param {Page} page @param {Hand} hand */
  run(s, page, hand) {
    const { x, y } = this;
    // Steps short enough that it cannot pass through a thing between two of them.
    const pull = hand ? Math.hypot(hand.x - x, hand.y - y) * FREE[0] * 0.4 : 0;
    const fast = Math.max(this.speed(), pull);
    const steps = Math.min(40, Math.max(1, Math.ceil(Math.max(s / STEP, (fast * s * 4) / this.r))));
    for (let i = 0; i < steps; i++) {
      this.move(s / steps, page, hand);
      this.sway(s / steps, page);
    }
    if (s) [this.ux, this.uy] = [(this.x - x) / s, (this.y - y) / s];
    this.fit(page);
  }
  /** @param {number} s @param {Page} page @param {Hand} hand */
  move(s, page, hand) {
    const { r, x, y } = this;
    const was = this.deep(page);
    const loss = 2 * PUSH * (hand ? HELD : LOSS);
    for (const [nx, ny, far] of this.walls(page)) {
      if (far >= r) continue;
      const by = (PUSH ** 2 * (r - far) - loss * (this.vx * nx + this.vy * ny)) * s;
      this.vx += nx * by;
      this.vy += ny * by;
    }
    if (hand) {
      // Solved exactly, so a dropped frame cannot throw it past the hand.
      const far = Math.hypot(x - hand.x, y - hand.y);
      const press = Math.min(1, was / (0.25 * r));
      const [free, hold] = [FREE, ON];
      const [w, reach] = [free[0] * (hold[0] / free[0]) ** press, free[1] * (hold[1] / free[1]) ** press];
      const pull = Math.min(1, reach / (far || 1));
      const [dx, dy] = [(x - hand.x) * pull, (y - hand.y) * pull];
      const e = Math.exp(-w * s);
      const [jx, jy] = [this.vx + w * dx, this.vy + w * dy];
      this.x += (dx + jx * s) * e - dx;
      this.y += (dy + jy * s) * e - dy;
      this.vx = (this.vx - jx * w * s) * e;
      this.vy = (this.vy - jy * w * s) * e;
    } else {
      const slow = Math.exp(-AIR * s);
      this.vx *= slow;
      this.vy *= slow;
      this.x += this.vx * s;
      this.y += this.vy * s;
    }
    const fast = this.speed() / FASTEST;
    if (!hand && fast > 1) [this.vx, this.vy] = [this.vx / fast, this.vy / fast];
    this.clear(page, r * CORE);
    // Between two things closer than its core: it stays where it was.
    const now = this.deep(page);
    if (now > r * (1 - CORE) + 1 && was < now) Object.assign(this, { x, y, vx: 0, vy: 0 });
  }
  /** How it is pressed, by everything it is on at once. Two things across from each other press one way; in a corner they cancel. @param {Page} page @returns {[number, number]} */
  pressed(page) {
    let [a, b, most] = [0, 0, 0];
    for (const [nx, ny, far] of this.walls(page)) {
      if (far >= this.r) continue;
      const k = Math.log(this.r / Math.max(far, this.r * CORE));
      a -= k * (nx * nx - ny * ny);
      b -= k * 2 * nx * ny;
      most = Math.max(most, k);
    }
    const all = Math.hypot(a, b);
    return all > most ? [(a * most) / all, (b * most) / all] : [a, b];
  }
  /** The wobble: long when fast, and late in taking up a squash and letting it go. @param {number} s @param {Page} page */
  sway(s, page) {
    const [a, b] = this.pressed(page);
    const { ux: vx, uy: vy } = this;
    const fast = Math.hypot(vx, vy);
    const long = Math.min(LONG, fast * STRETCH) / (fast * fast || 1);
    const [w, c] = [WOBBLE ** 2, 2 * CALM * WOBBLE];
    this.va += (w * (long * (vx * vx - vy * vy) + a * TAKES - this.a) - c * this.va) * s;
    this.vb += (w * (long * 2 * vx * vy + b * TAKES - this.b) - c * this.vb) * s;
    this.a += this.va * s;
    this.b += this.vb * s;
    const most = Math.hypot(this.a, this.b) / MOST;
    if (most > 1) Object.assign(this, { a: this.a / most, b: this.b / most, va: this.va / 2, vb: this.vb / 2 });
  }
  /** The shape for the room there is: squash and wobble together, then smaller where that would still lie over something. @param {Page} page */
  fit(page) {
    const [pa, pb] = this.pressed(page);
    const [a, b] = [this.a + pa * (1 - TAKES), this.b + pb * (1 - TAKES)];
    const k = Math.hypot(a, b);
    const [c, d] = [Math.cosh(k), k < 1e-5 ? 1 : Math.sinh(k) / k];
    this.m = [c + d * a, d * b, c - d * a];
    let size = 1;
    for (const [nx, ny, far] of this.walls(page)) size = Math.min(size, Math.max(0.3, far / this.edge(nx, ny)));
    this.m = [this.m[0] * size, this.m[1] * size, this.m[2] * size];
  }
}
