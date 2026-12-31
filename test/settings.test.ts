// The one reader of the settings while the database is slow or down (src/worker/settings.ts). Project `node`.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RESTRICTIVE, settingsReader } from "../src/worker/settings.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A reader and its database, which answers after `lag` ms, or never succeeds. */
function setting() {
  const at = { lag: 0, down: false, value: "on", reads: 0 };
  const all = async () => {
    const { down, value } = at;
    at.reads += 1;
    await new Promise((done) => setTimeout(done, at.lag));
    if (down) throw new Error("down");
    return { results: [{ key: "crowd", value }] };
  };
  const db = { prepare: () => ({ all }) } as never;
  const read = settingsReader();
  /** What a call answers and after how long. */
  const ask = async (options: object = {}) => {
    const from = Date.now();
    const { crowd } = await read(db, options);
    return [crowd, Date.now() - from];
  };
  const after = async <T>(asked: Promise<T>, ms = 20_000) => {
    await vi.advanceTimersByTimeAsync(ms);
    return asked;
  };
  return { at, ask, after };
}

// Break: a read that never ends stops every later one, or a switch turned off is never heard of again.
it("a read that is lost is made again, and the last answer counts for five minutes only", async () => {
  const { at, ask, after } = setting();
  await after(ask());
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(at, { lag: 60_000, down: true, reads: 0 });
  await vi.advanceTimersByTimeAsync(31_000);
  expect(await after(ask(), 6_000)).toEqual(["on", 1_000]);
  expect([await after(ask(), 1_000), at.reads]).toEqual([["on", 1_000], 2]);
  await vi.advanceTimersByTimeAsync(300_000);
  expect(await after(ask(), 60_000)).toEqual([RESTRICTIVE.crowd, 60_000]);

  // An answer older than a minute is not given while the new one is on its way, unless that takes over a second.
  {
    const { at, ask, after } = setting();
    await after(ask());
    await vi.advanceTimersByTimeAsync(100_000);
    Object.assign(at, { lag: 180, value: "off", reads: 0 });
    expect(await after(Promise.all([ask(), ask(), ask()]), 1_000)).toEqual([
      ["off", 180],
      ["off", 200],
      ["off", 200],
    ]);
    expect(at.reads).toBe(1);
    await vi.advanceTimersByTimeAsync(100_000);
    Object.assign(at, { lag: 4_000, value: "on" });
    expect(await after(Promise.all([ask(), ask()]), 1_000)).toEqual([
      ["off", 1_000],
      ["off", 1_000],
    ]);
  }
});

// Break: a step that creates state goes by an old switch, or an older read that ends late puts the old one back.
it("a fresh read waits for the database and never takes the last answer", async () => {
  const { at, ask, after } = setting();
  await after(ask());
  await vi.advanceTimersByTimeAsync(31_000);
  at.lag = 9_000;
  const slow = ask();
  await vi.advanceTimersByTimeAsync(1_000);
  Object.assign(at, { lag: 3_000, value: "off" });
  expect(await after(ask({ fresh: true }), 3_000)).toEqual(["off", 3_000]);
  expect(await after(slow)).toEqual(["on", 1_000]);
  expect(await ask()).toEqual(["off", 0]);
  vi.spyOn(console, "error").mockImplementation(() => {});
  at.down = true;
  expect(await after(ask({ fresh: true }))).toEqual([RESTRICTIVE.crowd, 3_000]);
});
