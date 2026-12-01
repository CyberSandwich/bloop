// The live viewer's pure client parts: what a swipe steps, the pages a converted deck has, which live files the room
// screen shows itself. Project `node`.
import { describe, expect, it } from "vitest";
import { pagesOf, reportBody, swipeStep, thumbOf } from "../public/js/core/demo.js";
import { widthFor } from "../public/js/core/live-pages.js";
import { converting, liveViewable, remoteable, screenKey } from "../public/js/core/states.js";

const deck = (derived: object | null, show = "deck") =>
  ({ kind: "file", id: "i1", name: "Talk.pptx", type: "pptx", size: 1, show, derived }) as never;
const done = { slides: true, pdf: true, pages: 3, motion: false };
const live = { mode: "live", kind: "owner" } as const;

it("REL-13 a screen's report carries the view's version as `base`, and none before a view", () => {
  const at = { item: "i1", page: 2, present: false };
  expect(reportBody(at, 7, { v: 4 })).toEqual({ ...at, seq: 7, base: 4 });
  expect(reportBody(at, 7, null)).toEqual({ ...at, seq: 7 });
});

it.each([
  ["left past the threshold is next", -60, 0, 1],
  ["right past the threshold is previous", 60, 5, -1],
  ["short of the threshold is a tap", 49, 0, 0],
  ["mostly vertical is a scroll", -80, 60, 0],
  ["a diagonal still mostly across steps", -80, 30, 1],
])("a swipe on the phone's preview: %s", (_name, dx, dy, step) => {
  expect(swipeStep(dx, dy)).toBe(step);
});

// A number is a page count: the demo's five pre-rendered page paths are its own.
it.each([
  ["a converted deck has one entry a page", done, live, ["s/1", "s/2", "s/3"]],
  ["a deck still converting has none", null, live, null],
  ["a deck converted to a PDF alone has none", { ...done, slides: false }, live, null],
  ["the demo's deck keeps its five pre-rendered pages", null, { mode: "demo" as const, kind: "owner" }, 5],
])("PAIR-16 the pages of a live deck come from its screen-safe flags: %s", (_name, derived, ctx, pages) => {
  const got = pagesOf(deck(derived), ctx);
  expect(typeof pages === "number" ? got?.length : got).toEqual(pages);
});

it("PAIR-16 a thumbnail is the bundle's once the link is known, and the type tile before", () => {
  expect(thumbOf(deck(done), live, "https://files.example/b/tok/")).toBe("https://files.example/b/tok/t.webp");
  expect(thumbOf(deck(done), live)).toBeNull();
});

describe("OPEN-08 which live files the room screen shows itself", () => {
  const view = (items: object[], shown: object | null = null) => ({ ...live, state: "open", items, shown }) as never;

  it.each([
    ["a converted deck", [deck(done)], null, "demo_open"],
    ["a deck still converting", [deck(null)], null, "demo_open"],
    ["a photo", [deck(null, "image")], null, "demo_open"],
    ["a deck the phone chose to open in the app", [deck(done)], { via: "app" }, "open"],
    ["a PDF", [deck(null, "pdf")], null, "open"],
  ])("%s", (_name, items, shown, key) => {
    expect(screenKey({ view: view(items, shown), link: "ok", errored: false, limited: false } as never)).toBe(key);
  });

  it("only a deck has a remote live, and only a deck is converting", () => {
    expect(remoteable(view([deck(done)]))).toBe(true);
    expect(remoteable(view([deck(null, "image")]))).toBe(false);
    expect(liveViewable(view([deck(null, "image")]))).toBe(true);
    expect([deck(null), deck(done), deck(null, "image")].map(converting)).toEqual([true, false, false]);
  });
});

it.each([
  [["480", "1920"], 1000, "1920"],
  [["1920", "480"], 300, "480"],
  [["480", "1920"], 9000, "1920"],
])("CONV-04 %j at %i px reads the %s pack", (widths, device, width) => {
  expect(widthFor(widths, device)).toBe(width);
});
