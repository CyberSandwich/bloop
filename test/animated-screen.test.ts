// The room screen's side of the animated view (r17 stage 1, lane L5): the animator that keeps one player frame over a
// deck's page images and gives it up on any failure. The frame itself is core/animated.js (tested in
// animated-client.test.ts); here it is a fake. No page. Project `node`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/${name}.js`);
const { createAnimator } = await load("viewer-animated");

// The animator against a fake frame and a fake open.
type Fake = {
  frame: { classList: { add: (c: string) => void } };
  go: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  onReady: (() => void) | null;

  onFail: ((reason: string) => void) | null;
  bundle: string;
};

const FILES = "https://files.example.test/b/tok/";
const TIMING = [{ clicks: 2 }, { clicks: 0, hidden: true }, { clicks: 1 }];
let opened: Fake[];
let failed: string[];

let late: number;

function fake(bundle: string): Fake {
  const one: Fake = {
    frame: { classList: { add() {} } },
    go: vi.fn(),
    dispose: vi.fn(),
    onReady: null,

    onFail: null,
    bundle,
  };
  opened.push(one);
  return one;
}

function animator() {
  return createAnimator({
    host: {},
    title: "Animated Slides",
    ready() {},
    staged() {},
    late: () => {
      late += 1;
    },
    failed: (key: string) => failed.push(key),
    open: (bundle: string) => fake(bundle),
  });
}
const target = (key = "k1", timing: () => Promise<unknown> = async () => TIMING, bundle = FILES, pages = 2) => ({
  key,
  bundle,
  pages,
  timing,
});
const flush = () => vi.advanceTimersByTimeAsync(0);
const last = () => opened.at(-1) as Fake;

beforeEach(() => {
  vi.useFakeTimers();
  opened = [];
  failed = [];
  late = 0;
  vi.stubGlobal("location", { origin: "https://app.example.test" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the animator", () => {
  it("opens nothing on the app's own origin: the player is never framed from it", async () => {
    const a = animator();
    a.sync(
      target("k1", async () => TIMING, "https://app.example.test/b/tok/"),
      1,
      0,
    );
    await flush();
    expect(opened).toHaveLength(0);
  });

  // A slow deck left the room on a loader for as long as its download took.
  it("a player that is not ready in time leaves the page to its image", async () => {
    const a = animator();
    a.sync(target(), 1, 0);
    await flush();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(late).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect([late, a.resolve("k1", 1, 1), a.clicks("k1", 1)]).toEqual([1, null, 0]);
  });

  it("keeps one frame at a time: another item's deck ends the first", async () => {
    const a = animator();
    a.sync(target("k1"), 1, 0);
    await flush();
    const first = last();
    a.sync(target("k2"), 1, 0);
    expect(first.dispose).toHaveBeenCalled();
    await flush();
    expect(opened).toHaveLength(2);
    a.sync(null, 1, 0);
    expect(last().dispose).toHaveBeenCalled();
    expect(a.live()).toBe(false);
  });

  it("a frame that fails is gone and reported once, and the images stay where they were", async () => {
    const a = animator();
    a.sync(target(), 2, 0);
    await flush();
    last().onReady?.();
    last().onFail?.("ready");
    expect(failed).toEqual(["k1"]);
    expect(last().dispose).toHaveBeenCalled();
    expect(a.live()).toBe(false);
    expect(a.resolve("k1", 2, 0)).toBeNull();
  });
});
