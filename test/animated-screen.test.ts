// The room screen's side of the animated view (r17 stage 1, lane L5): the builds it shows and when it reports them, the Next
// and Prev walk, and the animator that keeps one player frame over a deck's page images and gives it up on any failure. The
// frame itself is core/animated.js (tested in animated-client.test.ts, which also holds the reduced-motion seek); here it is
// a fake. No page. Project `node`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/${name}.js`);
const { createBuilds, walk } = await load("core/builds");
const { createAnimator } = await load("viewer-animated");

// A deck of three pages with 2, 0 and 3 builds, as the frame resolves a place once it is known.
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
    expect(b.shown()).toEqual({ step: 2, steps: 2 });
    // The turn does not report a step 0 over the stored one.
    expect(b.reports(turn(false, 0))).toBe(false);
    up = true;
    expect([b.ready(0), b.step, b.steps]).toEqual([0, 2, 2]);
    expect(b.shown()).toEqual({ step: 2, steps: 2 });
  });

  // A reload at a page's start told the phone it has no builds, so its Next turned the page.
  it("until the builds are known here, the count the phone holds for the page stands, and Next walks it", () => {
    const b = images();
    b.hear({ page: 3, step: 0, steps: 4 });
    b.settle(2, 0);
    expect(b.reports(turn(false, 2))).toBe(false);
    expect([b.shown(), walk({ page: 3, step: b.step, steps: b.steps }, 1, 5)]).toEqual([
      { step: 0, steps: 4 },
      { page: 3, step: 1 },
    ]);
    b.settle(2, 1);
    expect(b.shown()).toEqual({ step: 1, steps: 4 });
    b.settle(3, 0);
    expect(b.shown()).toEqual({ step: 0, steps: 0 });
  });

  // A player that came after the wait put the slide back to its first build.
  it("a player that comes late takes up the build the page had reached", () => {
    const b = ready();
    b.settle(0, 1);
    b.late();
    expect(b.steps).toBe(0);
    b.ready(0);
    expect(b.step).toBe(1);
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

describe("Next and Prev walk the builds, then the pages", () => {
  // A deck of 3 pages; the place is (page, step) of `steps` builds.
  it.each([
    ["next build", { page: 2, step: 1, steps: 3 }, 1, { page: 2, step: 2 }],
    ["next past the last build is the next page", { page: 2, step: 3, steps: 3 }, 1, { page: 3, step: 0 }],
    ["next on a page with no builds is the next page", { page: 1, step: 0, steps: 0 }, 1, { page: 2, step: 0 }],
    ["next at the last build of the last page is nowhere", { page: 3, step: 2, steps: 2 }, 1, null],
    ["prev build", { page: 2, step: 2, steps: 3 }, -1, { page: 2, step: 1 }],
    [
      "prev from the first state opens the earlier page at its last build",
      { page: 2, step: 0, steps: 3 },
      -1,
      { page: 1, step: -1 },
    ],
    ["prev at the first state of the first page is nowhere", { page: 1, step: 0, steps: 4 }, -1, null],
  ])("%s", (_name, at, dir, expected) => {
    expect(walk(at, dir, 3)).toEqual(expected);
  });
});

// The animator against a fake frame and a fake open.
type Fake = {
  frame: { classList: { add: (c: string) => void }; added: string[] };
  go: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  onReady: (() => void) | null;
  onState: ((s: { page: number; step: number; steps: number; running: boolean }) => void) | null;
  onFail: ((reason: string) => void) | null;
  bundle: string;
};

const FILES = "https://files.example.test/b/tok/";
const TIMING = [{ clicks: 2 }, { clicks: 0, hidden: true }, { clicks: 1 }];
let opened: Fake[];
let failed: string[];
let readied: number;
let staged: number;
let late: number;

function fake(bundle: string): Fake {
  const added: string[] = [];
  const one: Fake = {
    frame: { classList: { add: (c: string) => added.push(c) }, added },
    go: vi.fn(),
    dispose: vi.fn(),
    onReady: null,
    onState: null,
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
    ready: () => {
      readied += 1;
    },
    staged: () => {
      staged += 1;
    },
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
  readied = staged = late = 0;
  vi.stubGlobal("location", { origin: "https://app.example.test" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the animator", () => {
  it("opens one frame on the deck's bundle once its timing is known, and takes it to the place asked", async () => {
    const a = animator();
    a.sync(target(), 1, 0);
    expect(opened).toHaveLength(0);
    await flush();
    expect(opened).toHaveLength(1);
    expect(last().bundle).toBe(FILES);
    expect(last().go).toHaveBeenCalledWith(1, 0);
  });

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

  it("is on images until its timing is known, then resolves places with their builds (a hidden slide is no page)", async () => {
    const a = animator();
    a.sync(target(), 1, 0);
    expect([a.resolve("k1", 1, 1), a.clicks("k1", 1)]).toEqual([null, null]);
    await flush();
    expect(readied).toBe(1);
    expect(a.resolve("k1", 1, 1)).toEqual({ page: 1, step: 1, steps: 2 });
    expect(a.resolve("k1", 1, -1)).toEqual({ page: 1, step: 2, steps: 2 });
    expect(a.resolve("k1", 1, 3)).toEqual({ page: 2, step: 0, steps: 1 });
    expect(a.resolve("another", 1, 1)).toBeNull();
    // A page's image has every build on it: the room must not see it before they are called.
    expect([a.clicks("k1", 1), a.clicks("k1", 2), a.clicks("another", 1)]).toEqual([2, 1, null]);
    last().onReady?.();
    expect(readied).toBe(1);
  });

  // A slow deck left the room on a loader for as long as its download took.
  it("a player that is not ready in time leaves the page to its image, and takes the builds back once it is", async () => {
    const a = animator();
    a.sync(target(), 1, 0);
    await flush();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(late).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect([late, a.resolve("k1", 1, 1), a.clicks("k1", 1)]).toEqual([1, null, 0]);
    last().onReady?.();
    last().onState?.({ page: 1, step: 0, steps: 2, running: false });
    expect([readied, staged, a.resolve("k1", 1, 1)?.steps]).toEqual([2, 1, 2]);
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

  it.each([
    ["timing that cannot be read", async () => Promise.reject(new Error("slides.json"))],
    ["a deck without timing", async () => undefined],
    ["timing that is no list of slides", async () => [{ clicks: "two" }]],
  ])("%s is images, with no frame opened", async (_name, timing) => {
    const a = animator();
    a.sync(target("k1", timing), 1, 0);
    await flush();
    expect(failed).toEqual(["k1"]);
    expect(opened).toHaveLength(0);
  });

  it("a deck whose visible slides are not the page images is images: the viewer would turn pages it has no image for", async () => {
    const a = animator();
    a.sync(
      target("k1", async () => TIMING, FILES, 3),
      1,
      0,
    );
    await flush();
    expect(failed).toEqual(["k1"]);
    expect(opened).toHaveLength(0);
  });

  // A reload at a page's start, or a file come back to: the image has every build on it, the phone says none yet.
  it("a page with builds still to show takes the stage as soon as the frame is there", async () => {
    const a = animator();
    a.sync(target(), 1, 0);
    await flush();
    last().onReady?.();
    last().onState?.({ page: 1, step: 0, steps: 2, running: false });
    expect(a.live()).toBe(true);
  });

  it("with every build shown the images stay until a move; the frame takes the stage at the place moved to", async () => {
    const a = animator();
    a.sync(target(), 1, 2);
    await flush();
    last().onReady?.();
    last().onState?.({ page: 1, step: 2, steps: 2, running: false });
    expect(a.live()).toBe(false);
    a.sync(target(), 1, 1);
    expect(last().go).toHaveBeenLastCalledWith(1, 1);
    // A state that is not the place moved to is not it.
    last().onState?.({ page: 1, step: 2, steps: 2, running: false });
    expect(a.live()).toBe(false);
    last().onState?.({ page: 1, step: 1, steps: 2, running: true });
    expect(a.live()).toBe(true);
    expect(last().frame.added).toEqual(["is-live"]);
  });

  it("a move made before the frame was ready takes the stage when it comes up at that place", async () => {
    const a = animator();
    a.sync(target(), 1, 0);
    a.sync(target(), 2, 1);
    await flush();
    expect(last().go).toHaveBeenCalledWith(2, 1);
    last().onReady?.();
    last().onState?.({ page: 2, step: 1, steps: 1, running: false });
    expect(a.live()).toBe(true);
  });

  it("the same place twice sends nothing twice", async () => {
    const a = animator();
    a.sync(target(), 1, 1);
    await flush();
    a.sync(target(), 1, 1);
    expect(last().go).toHaveBeenCalledTimes(1);
  });
});
