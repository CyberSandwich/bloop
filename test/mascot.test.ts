// core/puck.js, the mark's motion with no page in it: it never rests over a box, and no frame rate (15 to 120 Hz) makes
// a number of it NaN. The mascot's DOM (core/mascot.js) is judged in the browser walk. Project `node`.
import { describe, expect, it } from "vitest";

// The browser modules are loaded by a built path: the test project's types have no DOM, which they are written against.
const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/${name}.js`);
const { Puck } = await load("core/puck");

type Box = { left: number; top: number; right: number; bottom: number; corner: number };
type Hand = { x: number; y: number } | null;
const R = 60;
const ROOM: [number, number] = [1000, 700];
const CARD: Box = { left: 320, top: 140, right: 680, bottom: 560, corner: 20 };
/** A second box beside the card, with a gap a squashed puck fits: a corner it can be pushed into. */
const SIDE: Box = { left: 790, top: 140, right: 960, bottom: 560, corner: 20 };
const PAGES = { card: { boxes: [CARD], room: ROOM }, corner: { boxes: [CARD, SIDE], room: ROOM } };

const run = (hz: number, seconds: number, step: (t: number) => Hand, puck: InstanceType<typeof Puck>, page: object) => {
  const dt = 1 / hz;
  for (let t = 0; t < seconds; t += dt) {
    puck.run(dt, page, step(t));
    for (const v of [puck.x, puck.y, puck.vx, puck.vy, puck.a, puck.b, ...puck.shape()])
      if (!Number.isFinite(v)) throw new Error(`NaN at ${hz} Hz, t=${t.toFixed(3)}`);
  }
};

describe("puck: the mark's motion", () => {
  it.each([15, 30, 60, 120])("is finite at %i Hz, held through a box and thrown into a corner", (hz) => {
    for (const page of Object.values(PAGES)) {
      const puck = new Puck(500, 350, R);
      puck.free(page);
      // The hand drags straight across the card, then lets go at a fast throw into the corner.
      run(hz, 1.5, (t) => ({ x: 500 + t * 300, y: 350 + t * 100 }), puck, page);
      run(hz, 6, () => null, puck, page);
      expect(puck.over(page)).toBeLessThanOrEqual(1);
    }
  });

  it.each(Object.entries(PAGES))("never rests over a box: %s", (_, page) => {
    for (const [x, y] of [
      [500, 350],
      [330, 150],
      [690, 550],
      [735, 340],
      [20, 20],
      [980, 680],
    ] as const) {
      const puck = new Puck(x, y, R);
      puck.free(page);
      // Held on the card's middle, then let go: it settles beside the box, not over it.
      run(60, 2, () => ({ x: 500, y: 350 }), puck, page);
      run(60, 6, () => null, puck, page);
      expect(puck.over(page), `from ${x},${y}`).toBeLessThanOrEqual(1);
      expect(puck.speed()).toBeLessThan(6);
    }
  });
});
