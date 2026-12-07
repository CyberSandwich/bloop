// A closing fold holds its end (the rows stay drawn until the caller changes what is), so the caller must be able to drop
// it: a fill left behind keeps a kept row at height 0 when the section reopens. No page: stub rows. Project `node`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fold } = await import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/core/motion.js`);

/** A row that records its animations. */
const row = () => {
  const cancelled: boolean[] = [];
  const el = {
    offsetHeight: 30,
    parentElement: {},
    style: { setProperty() {}, removeProperty() {} } as Record<string, unknown>,
    animations: [] as { cancel: () => void; finished: Promise<unknown>; options: Record<string, unknown> }[],
    animate(_frames: unknown, options: Record<string, unknown>) {
      const a = { cancel: () => cancelled.push(true), finished: new Promise(() => {}), options };
      el.animations.push(a);
      return a;
    },
  };
  return { el, cancelled };
};

beforeEach(() => {
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "200", rowGap: "2px" }));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});
afterEach(() => vi.unstubAllGlobals());

describe("fold", () => {
  it("a closing fold holds its end, and cancel drops every animation it started", () => {
    const [a, b] = [row(), row()];
    const chevron = row();
    const run = fold([a.el, b.el], false, chevron.el);
    expect(a.el.animations[0]?.options.fill).toBe("forwards");
    run.cancel();
    expect([a.cancelled.length, b.cancelled.length, chevron.cancelled.length]).toEqual([1, 1, 1]);
  });

  it("an opening fold holds nothing", () => {
    const a = row();
    fold([a.el], true);
    expect(a.el.animations[0]?.options.fill).toBe("none");
  });

  it("reduced motion starts nothing, and cancel is safe", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const a = row();
    const run = fold([a.el], false);
    run.cancel();
    expect(a.el.animations).toHaveLength(0);
  });
});
