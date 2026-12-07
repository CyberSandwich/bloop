// core/builds.js: the builds the room screen shows on a page and when it reports them (r17 stage 1, lane L5). No page.
import { describe, expect, it } from "vitest";

const { createBuilds } = await import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/core/builds.js`);

// A deck of three pages with 2, 0 and 3 builds, as the frame resolves a place once it is ready.
const CLICKS = [2, 0, 3];
type At = { page: number; step: number; steps: number };
const frameUp = (page: number, step: number): At => {
  const n = Math.min(Math.max(page, 1), CLICKS.length);
  const clicks = CLICKS[n - 1] as number;
  const s = step === -1 ? clicks : step;
  if (s > clicks && n < CLICKS.length) return { page: n + 1, step: 0, steps: CLICKS[n] as number };
  return { page: n, step: Math.min(s, clicks), steps: clicks };
};
const ready = () => createBuilds(frameUp);
const images = () => createBuilds(() => null);
const turn = (tap: boolean, page: number, was = { page: 0, step: 0 }) => ({ tap, page, was });

describe("the builds on the page", () => {
  it("takes a build and knows the page's total; END is the last build; past the last build is the next page", () => {
    const b = ready();
    expect([b.settle(0, 1), b.step, b.steps]).toEqual([0, 1, 2]);
    expect([b.settle(0, -1), b.step]).toEqual([0, 2]);
    expect([b.settle(0, 3), b.step, b.steps]).toEqual([1, 0, 0]);
  });

  it("on images there are no builds: step 0 of 0, whatever was asked", () => {
    const b = images();
    expect([b.settle(2, 0), b.step, b.steps]).toEqual([2, 0, 0]);
    expect(b.shown()).toEqual({ step: 0, steps: 0 });
  });

  it("a build asked before the frame is ready is held and reported as it was, then shown once the frame is ready", () => {
    let up = false;
    const b = createBuilds((p: number, s: number) => (up ? frameUp(p, s) : null));
    b.hear({ page: 1, step: 2, steps: 2 });
    b.settle(0, 2);
    expect(b.shown()).toEqual({ step: 2, steps: 0 });
    // The turn does not report a step 0 over the stored one.
    expect(b.reports(turn(false, 0))).toBe(false);
    up = true;
    expect([b.ready(0), b.step, b.steps]).toEqual([0, 2, 2]);
    expect(b.shown()).toEqual({ step: 2, steps: 2 });
  });

  it("a phone's turn is reported only when it landed with other builds than it was told", () => {
    const b = ready();
    b.hear({ page: 3, step: 0, steps: 0 });
    b.settle(2, 0);
    expect(b.reports(turn(false, 2))).toBe(true);
    b.hear({ page: 3, step: 0, steps: 3 });
    b.settle(2, 0);
    expect(b.reports(turn(false, 2))).toBe(false);
  });

  it("a tap here is reported when the page or the build changed, and not when neither did", () => {
    const b = ready();
    b.settle(0, 1);
    expect(b.reports(turn(true, 0))).toBe(true);
    expect(b.reports(turn(true, 0, { page: 0, step: 1 }))).toBe(false);
    expect(b.reports(turn(true, 1, { page: 0, step: 1 }))).toBe(true);
  });

  it("a new item or a failed frame drops the builds and what was held", () => {
    const b = images();
    b.hear({ page: 1, step: 2, steps: 2 });
    b.settle(0, 2);
    b.drop();
    expect([b.step, b.steps, b.shown()]).toEqual([0, 0, { step: 0, steps: 0 }]);
    expect(b.reports(turn(false, 0))).toBe(false);
  });
});
