// A film on the big screen keeps the server's clock (VID-06): public/js/viewer-video.js, with a video of the test's own.
// Project `node`.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../public/js/core/ui.js", () => ({ el: () => video }));
const { roll } = await import("../public/js/viewer-video.js");
type Tune = import("../public/js/viewer-media.js").Tune;

const T = 1_800_000_000_000;
let video: ReturnType<typeof fake>;
let told: Tune[];
let now = T;

/** As much of a video as the page works: what it is set to do it says by the same events a browser fires. */
function fake() {
  const on: Record<string, (() => void) | null> = {};
  return Object.assign(on, {
    ...{ currentTime: 0, duration: Number.NaN, paused: true, muted: false, ended: false },
    addEventListener() {},
    pause() {
      this.paused = true;
    },
    play() {
      this.paused = false;
      return Promise.resolve();
    },
  });
}

/** A film on the stage. */
function stage() {
  const shot = {
    ready: false,
    failed: false,
    fraction: null,
    stop() {},
  } as import("../public/js/viewer-media.js").Shot;
  roll(shot, "https://files.example.test/f/1/a.mp4", () => {});
  return (want: Tune) =>
    shot.tune?.(
      want,
      (next: Tune) => told.push(next),
      () => now,
    );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { userActivation: { isActive: false } });
  video = fake();
  told = [];
  now = T;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const film = { sound: "on", length: 90 } as const;

// Break: on a slow network the server's stamp on the film's own word pulls it back each time, and it never gets on.
it("VID-06 is not pulled back by its own word, however late that returns; a drag on the phone to the same second is", () => {
  const set = stage();
  Object.assign(video, { duration: 90, currentTime: 12 });
  set({ ...film, play: true, time: 20, since: T });
  expect(video.currentTime).toBe(20);
  vi.setSystemTime(T);
  video.currentTime = 12;
  video.onplaying?.();
  const own = told[0] as Tune;
  set(own);
  // The page's clock runs on by itself; what it takes for the server's moves with each view.
  vi.setSystemTime(T + 4000);
  now = T + 2000;
  video.currentTime = 16;
  set({ ...own, since: T + 3000 });
  video.onseeked?.();
  expect([video.currentTime, told.length]).toEqual([16, 1]);
  set({ ...own, since: T + 4000 });
  expect(video.currentTime).toBe(12);
});
