// Stepping from one item to the next in the large view (core/motion.js handover): same-ratio decks must not move the box,
// and a page still being read must not cut to a loader. Project `node`.
import { afterEach, expect, it, vi } from "vitest";
import { handover } from "../public/js/core/motion.js";

const calm = (on: boolean) =>
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: on && /reduce/.test(q), media: q }));
afterEach(() => vi.unstubAllGlobals());

it("an incoming page still being read waits behind the old face, which keeps the box's ratio", () => {
  calm(false);
  expect(handover(true, false)).toEqual({ keep: true, wait: true, fade: true });
});

it("a drawn incoming page cross-fades over the old face", () => {
  calm(false);
  expect(handover(true, true)).toEqual({ keep: true, wait: false, fade: true });
});

it("reduced motion cuts at once, never waiting on the page", () => {
  calm(true);
  expect(handover(true, false)).toEqual({ keep: true, wait: false, fade: false });
});

it("nothing before it (the first item opened) draws straight", () => {
  calm(false);
  expect(handover(false, false)).toEqual({ keep: false, wait: false, fade: false });
});
