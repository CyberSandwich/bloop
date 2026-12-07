// The room screen's side of the animated view (r17 stage 1, lane L5): the report's builds, the Next and Prev walk, and the
// animator that keeps one player frame over a deck's page images and gives it up on any failure. The frame itself is
// core/animated.js (tested in animated-client.test.ts, which also holds the reduced-motion seek); here it is a fake.
// No page. Project `node`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/${name}.js`);
const { reportBody } = await load("core/demo");
const { createAnimator, walk } = await load("viewer-animated");

describe("the screen's report", () => {
  const shown = { item: "a", page: 3, present: false };
  it.each([
    ["the images route reports no builds", shown, { step: 0, steps: 0 }],
    ["builds are carried as the viewer has them", { ...shown, step: 2, steps: 5 }, { step: 2, steps: 5 }],
    [
      "END (-1) is a number the viewer resolved before it got here",
      { ...shown, step: 5, steps: 5 },
      { step: 5, steps: 5 },
    ],
  ])("%s", (_name, body, builds) => {
    expect(reportBody(body, 7, { v: 4 })).toEqual({ ...body, ...builds, seq: 7, base: 4 });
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
  readied = 0;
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

  it("is on images until the frame is ready, then resolves places with their builds (a hidden slide is no page)", async () => {
    const a = animator();
    a.sync(target(), 1, 0);
    await flush();
    expect(a.resolve("k1", 1, 1)).toBeNull();
    last().onReady?.();
    expect(readied).toBe(1);
    expect(a.resolve("k1", 1, 1)).toEqual({ page: 1, step: 1, steps: 2 });
    expect(a.resolve("k1", 1, -1)).toEqual({ page: 1, step: 2, steps: 2 });
    expect(a.resolve("k1", 1, 3)).toEqual({ page: 2, step: 0, steps: 1 });
    expect(a.resolve("another", 1, 1)).toBeNull();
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

  it("the frame takes the stage at the first move after it is ready, when it reaches the place moved to", async () => {
    const a = animator();
    a.sync(target(), 1, 0);
    await flush();
    last().onReady?.();
    // Ready and still on the first place: the images stay.
    last().onState?.({ page: 1, step: 0, steps: 2, running: false });
    expect(a.live()).toBe(false);
    a.sync(target(), 1, 1);
    expect(last().go).toHaveBeenLastCalledWith(1, 1);
    // A state that is not the place moved to is not it.
    last().onState?.({ page: 1, step: 0, steps: 2, running: false });
    expect(a.live()).toBe(false);
    last().onState?.({ page: 1, step: 1, steps: 2, running: true });
    expect(a.live()).toBe(true);
    expect(last().frame.added).toEqual(["is-live"]);
  });

  it("a move made before the frame was ready takes the stage when it comes up at that place", async () => {
    const a = animator();
    a.sync(target(), 1, 0);
    a.sync(target(), 2, 0);
    await flush();
    expect(last().go).toHaveBeenCalledWith(2, 0);
    last().onReady?.();
    last().onState?.({ page: 2, step: 0, steps: 1, running: false });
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
