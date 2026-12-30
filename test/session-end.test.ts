// What a running session does by itself: the display stays on (core/awake.js), and the last minutes' one tap asks for no
// more than the server gives (phone/soon.js). Project `node`.
import { expect, it } from "vitest";
import { keepAwake } from "../public/js/core/awake.js";
import { MORE_MIN, moreMinutes } from "../public/js/core/more-time.js";

const settle = () => new Promise((done) => setTimeout(done, 0));

/** A page and its lock: `locks` holds one entry a request, true while it is held. */
function page() {
  const locks: boolean[] = [];
  const on = new Set<() => void>();
  const doc = {
    visibilityState: "visible",
    addEventListener: (_type: string, fn: () => void) => void on.add(fn),
    removeEventListener: (_type: string, fn: () => void) => void on.delete(fn),
  };
  const drops: (() => void)[] = [];
  const lock = {
    request: async () => {
      const i = locks.push(true) - 1;
      let told = () => {};
      const drop = () => {
        locks[i] = false;
        told();
      };
      drops[i] = drop;
      return {
        addEventListener: (_type: string, fn: () => void) => {
          told = fn;
        },
        release: async () => drop(),
      };
    },
  };
  const see = (state: string) => {
    doc.visibilityState = state;
    for (const fn of on) fn();
  };
  return { awake: keepAwake(lock as never, doc), locks, drops, see };
}

// The browser drops the lock when the page is hidden; not asked again, the room PC slept mid-lecture.
it("asks for the display again when the page comes back, and never after it let go", async () => {
  const p = page();
  p.awake.hold(true);
  await settle();
  p.see("hidden");
  p.drops[0]?.();
  p.see("visible");
  await settle();
  expect(p.locks).toEqual([false, true]);
  p.awake.hold(false);
  p.see("visible");
  await settle();
  expect(p.locks).toEqual([false, false]);
});

it("lets go of a lock that arrives after it was given up", async () => {
  const p = page();
  p.awake.hold(true);
  p.awake.hold(false);
  await settle();
  expect(p.locks).toEqual([false]);
});

// A tap that asked past the longest session was refused, and the session ended.
it("offers only the minutes that are left to give", () => {
  const end = 1_000_000;
  expect(moreMinutes(end, null)).toBe(MORE_MIN);
  expect(moreMinutes(end, end + 12.5 * 60_000)).toBe(12);
  expect(moreMinutes(end, end + 30_000)).toBe(0);
});
