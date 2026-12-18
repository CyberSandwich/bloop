// The live viewer's pure client parts: when a swipe's release steps, the pages a converted deck has, which live files the room
// screen shows itself. Project `node`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { phoneCopy } from "../public/js/core/copy-phone.js";
import { screenCopy } from "../public/js/core/copy-screen.js";
import { pagesOf, reportBody, thumbOf } from "../public/js/core/demo.js";
import { openDeck } from "../public/js/core/live-pages.js";
import { adopt, converting, liveViewable, onStage, phoneKey, remoteable, screenKey } from "../public/js/core/states.js";
import { decide, swipe } from "../public/js/core/swipe.js";

const deck = (derived: object | null, show = "deck") =>
  ({
    kind: "file",
    id: "i1",
    name: "Talk.pptx",
    type: "pptx",
    size: 1,
    show,
    derived,
  }) as never;
const done = { slides: true, pdf: true, pages: 3, motion: false };
const live = { mode: "live", kind: "owner" } as const;

describe("a screen's report", () => {
  const shown = { item: "i1", page: 2, present: false };
  it.each([
    ["the images route reports no builds", shown, { step: 0, steps: 0 }],
    ["builds are carried as the viewer has them", { ...shown, step: 2, steps: 5 }, { step: 2, steps: 5 }],
    [
      "END (-1) is a number the viewer resolved before it got here",
      { ...shown, step: 5, steps: 5 },
      { step: 5, steps: 5 },
    ],
  ])("REL-13 carries the view's version as `base`: %s", (_name, body, builds) => {
    expect(reportBody(body, 7, { v: 4 })).toEqual({ ...body, ...builds, seq: 7, base: 4 });
  });
});

it("a scanned screen keeps no title, no Continue and no instruction: the number and Back only", () => {
  for (const key of ["scanned", "choosing"] as const) {
    const c = screenCopy(key, { match: "42", mine: true, inSession: false } as never);
    expect(c.heading).toBe("");
    expect(c.controls).toEqual(["start_over"]);
    expect(c.line).toBe("Waiting for Approval, your phone shows 42");
  }
});

// A release on a 400 px slide, between the first page (no previous) and the last (no next).
const between = () => true;
const first = (dir: number) => dir > 0;
const last = (dir: number) => dir < 0;
it.each([
  ["past a quarter of the width, leftward, is next", -101, 0, between, 1],
  ["past a quarter of the width, rightward, is previous", 101, 0, between, -1],
  ["a quarter exactly springs back", -100, 0, between, 0],
  ["a short slow drag springs back", -40, -0.1, between, 0],
  ["a quick flick commits from a short drag", -30, -0.8, between, 1],
  ["a flick against the drag's way springs back", -30, 0.8, between, 0],
  ["no drag steps nothing", 0, 0, between, 0],
  ["no previous page before the first", 300, 0, first, 0],
  ["no next page after the last", -300, 0, last, 0],
  ["a flick at an edge still stops", 30, 0.9, first, 0],
])("a swipe's release: %s", (_name, dx, velocity, can, step) => {
  expect(decide(dx, velocity, 400, can)).toBe(step);
});

// A number is a page count: the demo's five pre-rendered page paths are its own.
it.each([
  ["a converted deck has one entry a page", done, live, ["s/1", "s/2", "s/3"]],
  ["a deck still converting has none", null, live, null],
  ["a deck converted to a PDF alone has none", { ...done, slides: false }, live, null],
  [
    "a converted file on a demo screen has its pages",
    done,
    { mode: "demo" as const, kind: "guest" },
    ["s/1", "s/2", "s/3"],
  ],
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
  const view = (items: object[], shown: object | null = null, extra: object = {}) =>
    ({ ...live, state: "open", items, shown, ...extra }) as never;

  it.each([
    ["a converted deck", [deck(done)], null, "demo_open"],
    ["a deck still converting", [deck(null)], null, "demo_open"],
    ["a photo", [deck(null, "image")], null, "demo_open"],
    ["a deck the phone chose to open in the app", [deck(done)], { via: "app" }, "open"],
    ["a PDF", [deck(null, "pdf")], null, "open"],
  ])("%s", (_name, items, shown, key) => {
    expect(
      screenKey({
        view: view(items, shown),
        link: "ok",
        errored: false,
        limited: false,
      } as never),
    ).toBe(key);
  });

  it.each([
    ["a video the screen shows", [deck(null, "video")], null, "open"],
    ["a deck the screen shows", [deck(done)], null, "open"],
    ["a deck opened in the app", [deck(done)], { via: "app" }, "open_fallback"],
  ])("a Download keeps the phone out of the fallback: %s", (_name, items, shown, key) => {
    const v = view(items, shown, { openMode: "download" });
    expect(phoneKey({ view: v, info: {}, canceled: false, error: null } as never)).toBe(key);
  });

  it.each([
    ["nothing handed over", [], ""],
    ["PowerPoint launched", ["protocol"], "Close the file on the room PC"],
    ["a download minted", ["download"], "Delete the download on the room PC"],
    [
      "PowerPoint, then its fallback download",
      ["protocol", "download"],
      "Close the file on the room PC and delete any download there",
    ],
  ])("Session Ended names only what the room PC was handed: %s", (_name, modes, line) => {
    const c = { pid: null, view: null, skew: 0, left: { ppt: false, download: false } };
    for (const openMode of modes) adopt(c, view([deck(done)], null, { openMode, now: 0 }), () => {});
    expect(phoneCopy("ended", { file: null, left: c.left }).body).toBe(line);
  });

  it("only a deck has a remote live, and only a deck is converting", () => {
    expect(remoteable(view([deck(done)]))).toBe(true);
    expect(remoteable(view([deck(null, "image")]))).toBe(false);
    expect(liveViewable(view([deck(null, "image")]))).toBe(true);
    expect([deck(null), deck(done), deck(null, "image")].map(converting)).toEqual([true, false, false]);
  });

  // Break: a converting Word file drawn as a photo asked for a link, was marked refused, and its pages never drew.
  it("a Word file is a deck on stage, never a photo; a photo and a video are", () => {
    const file = (type: string, show: string) => ({ ...(deck(null, show) as object), type }) as never;
    expect([file("docx", "deck"), file("jpg", "image"), file("mp4", "video")].map(onStage)).toEqual([
      false,
      true,
      true,
    ]);
  });
});

it.each([
  [["480", "1920"], 1000, "1920"],
  [["1920", "480"], 300, "480"],
  [["480", "1920"], 9000, "1920"],
])("CONV-04 %j at %i px reads the %s pack", async (widths, device, width) => {
  const reply = (ok: boolean, body: object) => ({
    ok,
    status: ok ? 200 : 404,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  });
  const packs = Object.fromEntries(widths.map((w) => [w, 1]));
  const offsets = Object.fromEntries(widths.map((w) => [w, [[0, 1]]]));
  const asked: string[] = [];
  vi.stubGlobal("document", { createElement: () => ({ setAttribute() {} }) });
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return url.endsWith("slides.json") ? reply(true, { packs, offsets }) : reply(false, {});
  });
  try {
    openDeck("https://files.example/b/tok/", () => {}, device).shot(1);
    await vi.waitFor(() => expect(asked.at(-1)).toBe(`https://files.example/b/tok/s/${width}.pack`));
  } finally {
    vi.unstubAllGlobals();
  }
});

/** A swipe over stub elements under reduced motion: a turn lands at once and its slide is held until the next press. */
const rig = (can: (d: number) => boolean) => {
  const on: Record<string, (e: object) => void> = {};
  const doc: Record<string, (e: object) => void> = {};
  const node = () => ({
    offsetWidth: 100,
    style: { setProperty() {}, removeProperty() {}, transform: "" },
    getAnimations: () => [],
    isConnected: true,
  });
  const box = {
    clientWidth: 100,
    classList: { add() {}, remove() {} },
    addEventListener: (t: string, f: (e: object) => void) => (on[t] = f),
  };
  vi.stubGlobal("document", { addEventListener: (t: string, f: (e: object) => void) => (doc[t] = f) });
  vi.stubGlobal("window", { setTimeout });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const step = vi.fn();
  const slide = swipe(box as never, { face: () => node() as never, ghost: () => null, can, step });
  const press = { isPrimary: true, pointerType: "touch", pointerId: 1, clientY: 0, timeStamp: 0 };
  const at = (clientX: number, timeStamp = 0) => ({ ...press, clientX, timeStamp });
  return {
    step,
    slide,
    down: (x: number) => on.pointerdown?.(at(x)),
    move: (x: number, t: number) => doc.pointermove?.(at(x, t)),
    up: (x: number, t: number) => doc.pointerup?.(at(x, t)),
  };
};

describe("a swipe on its own buttons", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("a tap while a turn is held does not land it, so its click is not lost", () => {
    const { down, move, up, slide, step } = rig(() => true);
    down(0);
    move(-80, 10);
    up(-80, 20);
    expect([step.mock.calls.length, slide.busy()]).toEqual([1, true]);
    down(0);
    up(0, 30);
    expect(slide.busy()).toBe(true);
  });

  it("a step runs where no page lies that way only for the caller's own run", () => {
    const { slide, step } = rig(() => false);
    slide.go(1);
    expect(step).not.toHaveBeenCalled();
    const own = vi.fn();
    slide.go(1, own);
    expect(own).toHaveBeenCalledOnce();
  });
});
