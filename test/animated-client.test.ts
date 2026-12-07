// The animated view's two ends and its pure step rules (r17 stage 1, lane L4): core/steps.js, core/animated.js (the
// screen's end) and player/frame.js (the sandboxed frame's end), each with a fake of its peer. No page. Project `node`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The browser modules are loaded by a built path: the test project's types have no DOM, which they are written against.
const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/${name}.js`);
const { check, fromPlayer, pagePlan, resolve, toPlayer, END, MAX_STEPS } = await load("core/steps");
const { open, withinLimits, ACK_MS, READY_MS, SETTLE_MS, MAX_ENTRIES, MAX_UNPACKED } = await load("core/animated");
const { serve, scrub, reaches, quiet } = await load("player/frame");

// Slide 0 has two builds and an auto first group, slide 1 is hidden, slide 2 has one build.
const TIMING = [{ clicks: 2, auto: true }, { clicks: 0, hidden: true }, { clicks: 1 }];
const PAGES = pagePlan(TIMING);
const READY = { slides: 3, steps: [3, 0, 1], diagnostics: 0 };

describe("steps: the pages and their builds", () => {
  it("maps pages onto visible slides, hidden ones skipped", () => {
    expect(PAGES).toEqual([
      { clicks: 2, auto: 1, slide: 0 },
      { clicks: 1, auto: 0, slide: 2 },
    ]);
  });

  it.each([
    ["a page's first build", 1, 0, { page: 1, step: 0, steps: 2 }],
    ["END is the last build", 1, END, { page: 1, step: 2, steps: 2 }],
    ["a step past the last build is the next page at step 0", 1, 3, { page: 2, step: 0, steps: 1 }],
    ["past the last build of the last page holds", 2, 9, { page: 2, step: 1, steps: 1 }],
    ["a page past the end holds at the last", 9, 0, { page: 2, step: 0, steps: 1 }],
    ["a page before the first holds at the first", 0, 1, { page: 1, step: 1, steps: 2 }],
    ["a negative step that is not END is the first build", 1, -5, { page: 1, step: 0, steps: 2 }],
    ["a step that is not a number is the first build", 1, Number.NaN, { page: 1, step: 0, steps: 2 }],
  ])("resolve: %s", (_name, page, step, expected) => {
    expect(resolve(PAGES, page, step)).toEqual(expected);
  });

  it.each([
    ["an auto first group is one the player has already counted", 1, 0, { slide: 0, step: 1 }],
    ["and bloop's last build is the player's last group", 1, 2, { slide: 0, step: 3 }],
    ["the slide after a hidden one", 2, 1, { slide: 2, step: 1 }],
  ])("toPlayer: %s", (_name, page, step, expected) => {
    expect(toPlayer(PAGES, page, step)).toEqual(expected);
  });

  it.each([
    ["the entry state of an auto page is step 0", 0, 1, { page: 1, step: 0, steps: 2 }],
    ["a state below the auto group (a slide change playing) is step 0", 0, 0, { page: 1, step: 0, steps: 2 }],
    ["the last group is the last build", 0, 3, { page: 1, step: 2, steps: 2 }],
    ["the slide after a hidden one is the next page", 2, 0, { page: 2, step: 0, steps: 1 }],
    ["a hidden slide is no page", 1, 0, null],
  ])("fromPlayer: %s", (_name, slide, step, expected) => {
    expect(fromPlayer(PAGES, slide, step)).toEqual(expected);
  });
});

describe("steps: the agreement check", () => {
  it("accepts a player with every slide and maps pages onto its slides", () => {
    expect(check(TIMING, READY)).toEqual({ ok: true, pages: PAGES });
  });

  it("accepts a player with only the visible slides and maps pages onto those", () => {
    const verdict = check(TIMING, { slides: 2, steps: [3, 1], diagnostics: 0 });
    expect(verdict).toEqual({
      ok: true,
      pages: [
        { clicks: 2, auto: 1, slide: 0 },
        { clicks: 1, auto: 0, slide: 1 },
      ],
    });
  });

  it.each([
    ["a converter diagnostic", TIMING, { ...READY, diagnostics: 1 }, "diagnostics"],
    ["a slide count that fits neither", TIMING, { slides: 5, steps: [3, 0, 1, 0, 0], diagnostics: 0 }, "slides"],
    [
      "a trigger sequence on any slide, hidden or not",
      [{ clicks: 0 }, { clicks: 0, hidden: true, triggers: true }],
      { slides: 2, steps: [0, 0], diagnostics: 0 },
      "triggers",
    ],
    ["an auto group the player did not count", TIMING, { ...READY, steps: [2, 0, 1] }, "steps"],
    ["a click the player did not count", TIMING, { ...READY, steps: [3, 0, 0] }, "steps"],
    ["a hidden slide's mismatch", TIMING, { ...READY, steps: [3, 1, 1] }, "steps"],
    [
      "more builds than a page can carry",
      [{ clicks: MAX_STEPS + 1 }],
      { slides: 1, steps: [MAX_STEPS + 1], diagnostics: 0 },
      "steps",
    ],
    ["no timing", null, READY, "timing"],
    [
      "a timing with a slide that has no clicks count",
      [{ clicks: 1 }, {}],
      { slides: 2, steps: [1, 0], diagnostics: 0 },
      "timing",
    ],
  ])("falls to images on %s", (_name, timing, player, reason) => {
    expect(check(timing, player)).toEqual({ ok: false, reason });
  });
});

/** A zip's end record and central directory only: one 1-byte-named entry per declared unpacked size. */
function zip(
  sizes: number[],
  end: { count?: number; size?: number; offset?: number; disk?: number; here?: number; trailing?: number } = {},
) {
  const entry = 47;
  const buf = new ArrayBuffer(sizes.length * entry + 22 + (end.trailing ?? 0));
  const v = new DataView(buf);
  sizes.forEach((n, i) => {
    v.setUint32(i * entry, 0x02014b50, true);
    v.setUint32(i * entry + 24, n, true);
    v.setUint16(i * entry + 28, 1, true);
  });
  const at = sizes.length * entry;
  v.setUint32(at, 0x06054b50, true);
  v.setUint16(at + 4, end.disk ?? 0, true);
  v.setUint16(at + 8, end.here ?? end.count ?? sizes.length, true);
  v.setUint16(at + 10, end.count ?? sizes.length, true);
  v.setUint32(at + 12, end.size ?? sizes.length * entry, true);
  v.setUint32(at + 16, end.offset ?? 0, true);
  return buf;
}

describe("animated: the deck's zip is bounded before the converter sees it", () => {
  it.each([
    ["a small deck", zip([10, 20]), true],
    ["an empty archive", zip([]), true],
    ["more entries than the cap", zip(new Array(MAX_ENTRIES + 1).fill(1)), false],
    ["declared unpacked size over the cap", zip([MAX_UNPACKED, 1]), false],
    ["a zip64 sentinel size", zip([0xffffffff]), false],
    ["a zip64 sentinel count", zip([1], { count: 0xffff }), false],
    ["a directory that holds fewer entries than the end record counts", zip([1, 1], { count: 3 }), false],
    ["a directory whose length is not what the end record says", zip([1], { size: 5 }), false],
    ["a split archive", zip([1], { disk: 1 }), false],
    ["entries on this disk that are not all entries", zip([1, 1], { here: 1 }), false],
    ["bytes after the end record", zip([1], { trailing: 1 }), false],
    ["bytes that are not a zip", new ArrayBuffer(8), false],
    ["no bytes", new ArrayBuffer(0), false],
  ])("%s", (_name, buffer, ok) => {
    expect(withinLimits(buffer)).toBe(ok);
  });

  it("a deck past the caps falls to images and is never sent to the frame", async () => {
    const { handle, events } = start();
    zipBytes = zip([MAX_UNPACKED, 1]);
    handle.go(1, 0);
    fromFrame({ t: "hello" });
    await flush();
    expect(events.fail).toEqual(["limits"]);
    expect(decks()).toEqual([]);
  });
});

// The screen's end, against a fake iframe.
type Sent = { msg: Record<string, unknown>; origin: string; transfer: unknown[] };

function fakeFrame() {
  const sent: Sent[] = [];
  const events: Record<string, (() => void)[]> = {};
  const win = {
    postMessage: (msg: Record<string, unknown>, origin: string, transfer: unknown[] = []) =>
      sent.push({ msg, origin, transfer }),
  };
  return {
    sent,
    attrs: {} as Record<string, string>,
    title: "",
    src: "",
    removed: false,
    contentWindow: win,
    setAttribute(k: string, v: string) {
      this.attrs[k] = v;
    },
    addEventListener(type: string, fn: () => void) {
      events[type] = [...(events[type] ?? []), fn];
    },
    remove() {
      this.removed = true;
    },
    fire(type: string) {
      for (const fn of events[type] ?? []) fn();
    },
  };
}

let handlers: ((e: unknown) => void)[] = [];
let listened: string[] = [];
let reduce = false;
let frame: ReturnType<typeof fakeFrame>;
let deckStatus = 200;
let zipBytes: ArrayBuffer;

beforeEach(() => {
  vi.useFakeTimers();
  reduce = false;
  deckStatus = 200;
  zipBytes = zip([10]);
  handlers = [];
  listened = [];
  frame = fakeFrame();
  vi.stubGlobal("document", { createElement: () => frame });
  vi.stubGlobal("matchMedia", () => ({ matches: reduce }));
  vi.stubGlobal("addEventListener", (t: string, fn: (e: unknown) => void) => {
    listened.push(t);
    handlers.push(fn);
  });
  vi.stubGlobal("removeEventListener", (_t: string, fn: (e: unknown) => void) => {
    handlers = handlers.filter((h) => h !== fn);
  });
  vi.stubGlobal("fetch", async () => ({
    ok: deckStatus === 200,
    status: deckStatus,
    headers: { get: () => null },
    blob: async () => ({ arrayBuffer: async () => zipBytes }),
    text: async () => "{}",
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const BUNDLE = "https://files.example.test/b/tok/";
const NONCE = "frame-nonce";
const flush = () => vi.advanceTimersByTimeAsync(0);

/** A message as the browser delivers it: from the frame's window with the sandbox's origin unless told otherwise. */
const deliver = (data: unknown, over: { source?: unknown; origin?: string } = {}) => {
  const e = { data, source: "source" in over ? over.source : frame.contentWindow, origin: over.origin ?? "null" };
  for (const h of [...handlers]) h(e);
};
const fromFrame = (m: Record<string, unknown>) => deliver({ nonce: NONCE, ...m });

function start(timing: unknown = TIMING) {
  const events = { fail: [] as string[], ready: [] as unknown[], shown: [] as unknown[] };
  const handle = open(BUNDLE, timing, { host: { append() {} }, title: "Animated slides" });
  handle.onFail = (r: string) => events.fail.push(r);
  handle.onReady = (i: unknown) => events.ready.push(i);
  handle.onState = (s: unknown) => events.shown.push(s);
  return { handle, events };
}
const decks = () => frame.sent.filter((s) => s.msg.t === "deck");
const commands = () => frame.sent.filter((s) => s.msg.t === "go").map((s) => s.msg);

/** The deck is fetched, the frame says hello and the player reports the deck's slides. */
async function ready(timing: unknown = TIMING, report = READY) {
  const s = start(timing);
  s.handle.go(1, 0);
  fromFrame({ t: "hello" });
  await flush();
  fromFrame({ t: "ready", ...report, ms: { load: 1, convert: 2, mount: 3 } });
  return s;
}
/** The player is found at (slide, step): a state of the last command's seq, as a later poll would post. */
const sit = (slide: number, step: number, over: Record<string, unknown> = {}) =>
  fromFrame({
    t: "state",
    seq: (commands().at(-1) as { seq: number }).seq,
    slide,
    step,
    steps: 3,
    running: false,
    transition: false,
    ...over,
  });
/** The frame's answer to the last command: the place it reports. */
const answer = (over: Record<string, unknown> = {}) => {
  const cmd = commands().at(-1) as Record<string, number>;
  fromFrame({
    t: "state",
    seq: cmd.seq,
    slide: cmd.slide,
    step: cmd.step,
    steps: 3,
    running: false,
    transition: false,
    ...over,
  });
};

describe("animated: the frame and who may speak", () => {
  it("ANIM-01 the iframe is sandboxed, inert, titled and loads the player from the bundle's own origin", () => {
    start();
    expect(frame.attrs).toEqual({ sandbox: "allow-scripts", inert: "" });
    expect(frame.title).toBe("Animated slides");
    expect(frame.src).toBe("https://files.example.test/x/player");
  });

  it("the screen page takes no key, wheel or touch input for the player: it listens for messages only, and the frame is inert", () => {
    start();
    expect(listened).toEqual(["message"]);
    expect(frame.attrs).toMatchObject({ inert: "" });
    // No popups or top navigation: a deck's hyperlink cannot open or move anything outside the frame.
    expect(frame.attrs.sandbox).toBe("allow-scripts");
  });

  it("each deck gets its own frame: dispose removes it, and a new open makes another", () => {
    const first = frame;
    start().handle.dispose();
    expect(first.removed).toBe(true);
    frame = fakeFrame();
    start();
    expect(frame).not.toBe(first);
    expect(frame.removed).toBe(false);
  });

  it("ANIM-02 a hello from another window, or from an origin that is not the sandbox's, is dropped", async () => {
    const { handle } = start();
    handle.go(1, 0);
    deliver({ t: "hello", nonce: NONCE }, { source: {} });
    deliver({ t: "hello", nonce: NONCE }, { origin: "https://files.example.test" });
    deliver({ t: "hello", nonce: NONCE }, { source: null });
    await flush();
    expect(decks()).toEqual([]);
    fromFrame({ t: "hello" });
    await flush();
    expect(decks()).toHaveLength(1);
  });

  it("ANIM-02 an unknown type, a missing or oversized nonce and a malformed ready are dropped without ending the frame", async () => {
    const { events } = await ready();
    for (const bad of [
      { t: "eval", nonce: NONCE },
      { t: "state", slide: 1 },
      { nonce: NONCE },
      { t: "state", nonce: "n".repeat(65), seq: 1, slide: 0, step: 0, steps: 0, running: false, transition: false },
      { t: "state", nonce: NONCE, seq: 1, slide: -1, step: 0, steps: 0, running: false, transition: false },
      { t: "state", nonce: NONCE, seq: 1, slide: 0, step: 1e9, steps: 0, running: false, transition: false },
      { t: "state", nonce: NONCE, seq: 1, slide: 0, step: 0, steps: 0, running: "no", transition: false },
      null,
      "text",
    ])
      deliver(bad);
    expect(events.fail).toEqual([]);
    expect(commands()).toHaveLength(1);
  });

  it("ANIM-02 a message with another nonce than the frame's hello is dropped", async () => {
    const { events } = start();
    fromFrame({ t: "hello" });
    deliver({ t: "error", nonce: "other" });
    expect(events.fail).toEqual([]);
    fromFrame({ t: "error" });
    expect(events.fail).toEqual(["error"]);
  });

  it("ANIM-04 the deck goes once, to the frame that said hello, by transfer", async () => {
    const { handle, events } = start();
    handle.go(1, 0);
    await flush();
    expect(decks()).toEqual([]);
    fromFrame({ t: "hello" });
    deliver({ t: "hello", nonce: "second-hello" });
    await flush();
    const [sent] = decks();
    expect(sent?.msg).toMatchObject({ t: "deck", nonce: NONCE });
    expect(sent?.origin).toBe("*");
    expect(sent?.transfer).toEqual([sent?.msg.bytes]);
    expect(decks()).toHaveLength(1);
    // The first hello's nonce is still the one trusted.
    fromFrame({ t: "error" });
    expect(events.fail).toEqual(["error"]);
  });

  it("ANIM-03 a second load of the iframe ends it and falls back", async () => {
    const { handle, events } = start();
    frame.fire("load");
    handle.go(1, 0);
    expect(events.fail).toEqual([]);
    frame.fire("load");
    expect(events.fail).toEqual(["navigated"]);
    expect(frame.removed).toBe(true);
  });

  it("a frame error ends it once, and later messages change nothing", async () => {
    const { events } = await ready();
    fromFrame({ t: "error" });
    fromFrame({ t: "error" });
    expect(events.fail).toEqual(["error"]);
    expect(handlers).toEqual([]);
  });

  it("a deck route that answers 404 is images by design, any other failure is a fetch failure", async () => {
    deckStatus = 404;
    const { handle, events } = start();
    handle.go(1, 0);
    await flush();
    expect(events.fail).toEqual(["unavailable"]);
    frame = fakeFrame();
    deckStatus = 500;
    const second = start();
    second.handle.go(1, 0);
    await flush();
    expect(second.events.fail).toEqual(["fetch"]);
  });

  it("dispose removes the frame and stops listening", async () => {
    const { handle, events } = await ready();
    handle.dispose();
    expect(frame.removed).toBe(true);
    expect(handlers).toEqual([]);
    expect(events.fail).toEqual([]);
  });
});

describe("animated: timing and agreement", () => {
  it("ANIM-06 a frame that never says hello fails after READY_MS from the first go", async () => {
    const { handle, events } = start();
    await vi.advanceTimersByTimeAsync(READY_MS * 2);
    expect(events.fail).toEqual([]);
    handle.go(1, 0);
    await vi.advanceTimersByTimeAsync(READY_MS - 1);
    expect(events.fail).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(events.fail).toEqual(["hello"]);
  });

  it("ANIM-06 convert and mount over READY_MS fail, counted from the bytes sent", async () => {
    const { handle, events } = start();
    handle.go(1, 0);
    fromFrame({ t: "hello" });
    await flush();
    await vi.advanceTimersByTimeAsync(READY_MS - 1);
    expect(events.fail).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(events.fail).toEqual(["ready"]);
  });

  it("ANIM-06 a command with no state within ACK_MS fails", async () => {
    const { events } = await ready();
    await vi.advanceTimersByTimeAsync(ACK_MS - 1);
    expect(events.fail).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(events.fail).toEqual(["ack"]);
  });

  it("reports the fetch, convert and mount split when the player is ready", async () => {
    const { events } = await ready();
    expect(events.ready).toEqual([
      { ms: { fetch: expect.any(Number), load: 1, convert: 2, mount: 3, total: expect.any(Number) }, slides: 3 },
    ]);
  });

  it.each([
    ["a diagnostic", { ...READY, diagnostics: 2 }, "diagnostics"],
    ["a slide count that fits neither", { slides: 4, steps: [0, 0, 0, 0], diagnostics: 0 }, "slides"],
    ["a build count that disagrees with the XML", { ...READY, steps: [2, 0, 1] }, "steps"],
  ])("a ready with %s falls to images", async (_name, report, reason) => {
    const { handle, events } = start();
    handle.go(1, 0);
    fromFrame({ t: "hello" });
    await flush();
    fromFrame({ t: "ready", ...report, ms: {} });
    expect(events.fail).toEqual([reason]);
    expect(events.ready).toEqual([]);
  });

  it("a ready before the bytes were sent, or a second one, is ignored", async () => {
    const { handle, events } = start();
    fromFrame({ t: "hello" });
    fromFrame({ t: "ready", ...READY, ms: {} });
    expect(events.ready).toEqual([]);
    handle.go(1, 0);
    await flush();
    fromFrame({ t: "ready", ...READY, ms: {} });
    fromFrame({ t: "ready", ...READY, steps: [9, 9, 9], ms: {} });
    expect(events.ready).toHaveLength(1);
    expect(events.fail).toEqual([]);
  });
});

describe("animated: driving the player", () => {
  it("seeks to the place first asked for, in the player's numbers (auto group counted)", async () => {
    const { events } = await ready();
    expect(commands()).toEqual([{ t: "go", nonce: NONCE, seq: 1, how: "seek", slide: 0, step: 1 }]);
    answer();
    expect(events.shown).toEqual([{ page: 1, step: 0, steps: 2, running: false }]);
  });

  it("one build forward plays it; the place reached is reported with its animation running", async () => {
    const { handle, events } = await ready();
    answer();
    handle.go(1, 1);
    expect(commands().at(-1)).toMatchObject({ how: "play", slide: 0, step: 2 });
    answer({ running: true });
    expect(events.shown.at(-1)).toEqual({ page: 1, step: 1, steps: 2, running: true });
    answer({ running: false });
    expect(events.shown.at(-1)).toEqual({ page: 1, step: 1, steps: 2, running: false });
  });

  it.each([
    ["two builds on", [1, 0], [1, 2], { slide: 0, step: 3 }],
    ["END of the page", [1, 0], [1, END], { slide: 0, step: 3 }],
    ["one build back", [1, 2], [1, 1], { slide: 0, step: 2 }],
    ["a page turned back to END", [2, 1], [1, END], { slide: 0, step: 3 }],
    ["a page turned forward from the middle of the last", [1, 1], [2, 0], { slide: 2, step: 0 }],
  ])("%s seeks", async (_name, from, to, expected) => {
    const { handle } = await ready();
    answer();
    handle.go(from[0] as number, from[1] as number);
    answer();
    handle.go(to[0] as number, to[1] as number);
    expect(commands().at(-1)).toMatchObject({ how: "seek", ...expected });
  });

  it("from the last build, the next page is one animated move over the hidden slide", async () => {
    const { handle, events } = await ready();
    answer();
    handle.go(1, END);
    answer();
    handle.go(2, 0);
    expect(commands().at(-1)).toMatchObject({ how: "play", slide: 2, step: 0 });
    answer({ running: true, transition: true });
    expect(events.shown.at(-1)).toEqual({ page: 2, step: 0, steps: 1, running: true });
  });

  it("a slide change still playing is left to finish, then seeked to if it does not", async () => {
    // Page 2's first build plays by itself, so the player only reaches its place once the slide change ends.
    const { handle, events } = await ready([{ clicks: 0 }, { clicks: 1, auto: true }], {
      slides: 2,
      steps: [0, 2],
      diagnostics: 0,
    });
    answer();
    handle.go(2, 0);
    expect(commands().at(-1)).toMatchObject({ how: "play", slide: 1, step: 1 });
    const turn = commands().length;
    sit(1, 0, { running: true, transition: true });
    handle.go(2, 0);
    expect(commands()).toHaveLength(turn);
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    expect(commands()).toHaveLength(turn);
    await vi.advanceTimersByTimeAsync(1);
    expect(commands().at(-1)).toMatchObject({ how: "seek", slide: 1, step: 1 });
    expect(events.fail).toEqual([]);
  });

  it("a player that keeps posting while it plays cannot push the settle deadline back", async () => {
    const { handle, events } = await ready([{ clicks: 0 }, { clicks: 1, auto: true }], {
      slides: 2,
      steps: [0, 2],
      diagnostics: 0,
    });
    answer();
    handle.go(2, 0);
    const turn = commands().length;
    for (let i = 0; i < 4; i++) {
      sit(1, 0, { running: true, transition: true });
      await vi.advanceTimersByTimeAsync(SETTLE_MS / 5);
    }
    sit(1, 0, { running: true, transition: true });
    expect(commands()).toHaveLength(turn);
    await vi.advanceTimersByTimeAsync(SETTLE_MS / 5);
    expect(commands().at(-1)).toMatchObject({ how: "seek", slide: 1, step: 1 });
    expect(events.fail).toEqual([]);
  });

  it("a slide change that ends in time is reported at its place without a seek", async () => {
    const { handle, events } = await ready([{ clicks: 0 }, { clicks: 1, auto: true }], {
      slides: 2,
      steps: [0, 2],
      diagnostics: 0,
    });
    answer();
    handle.go(2, 0);
    const turn = commands().length;
    sit(1, 0, { running: true, transition: true });
    sit(1, 1, { running: true });
    expect(commands()).toHaveLength(turn);
    expect(events.shown.at(-1)).toEqual({ page: 2, step: 0, steps: 1, running: true });
  });

  it("a play that lands elsewhere is corrected by one seek, and a seek that misses ends the frame", async () => {
    const { handle, events } = await ready();
    answer();
    handle.go(1, 1);
    answer({ step: 2, running: false });
    answer({ step: 5 });
    expect(commands().at(-1)).toMatchObject({ how: "seek" });
    answer({ step: 5 });
    expect(events.fail).toEqual(["stuck"]);
  });

  it("a request made while a command is in flight waits for its answer, then goes to the newest place", async () => {
    const { handle } = await ready();
    const first = commands().length;
    handle.go(2, 0);
    handle.go(1, 2);
    expect(commands()).toHaveLength(first);
    answer();
    expect(commands().at(-1)).toMatchObject({ how: "seek", slide: 0, step: 3 });
  });

  it("reduced motion never plays: every move is a seek, and a player still running after one is images", async () => {
    reduce = true;
    const { handle, events } = await ready();
    answer();
    handle.go(1, 1);
    expect(commands().at(-1)).toMatchObject({ how: "seek", slide: 0, step: 2 });
    answer({ running: true });
    expect(events.fail).toEqual(["motion"]);
  });

  it("go resolves END and overflow the way the screen reports them", async () => {
    const { handle } = start();
    expect(handle.go(1, END)).toEqual({ page: 1, step: 2, steps: 2 });
    expect(handle.go(1, 3)).toEqual({ page: 2, step: 0, steps: 1 });
  });

  it("an answer newer than any command sent, or older than one applied, is dropped", async () => {
    const { handle, events } = await ready();
    answer();
    handle.go(1, 1);
    answer({ running: true });
    const shown = events.shown.length;
    const sent = commands().length;
    fromFrame({ t: "state", seq: 99, slide: 0, step: 3, steps: 3, running: false, transition: false });
    fromFrame({ t: "state", seq: 1, slide: 0, step: 3, steps: 3, running: false, transition: false });
    expect(events.shown).toHaveLength(shown);
    expect(commands()).toHaveLength(sent);
  });
});

// The frame's end, against a fake window and a fake player that follows the real one's counting: `step` is the groups
// completed, the one in flight not yet among them.
function fakePlayer(steps: number[]) {
  const calls: string[] = [];
  const p = {
    cur: 0,
    step: 0,
    running: false,
    transition: null as string | null,
    data: {
      slides: steps.map((n) => ({ timing: { main: new Array(n).fill(0) } })),
      show: { useTimings: true, loop: true, keep: 1 },
    },
    calls,
    state() {
      return { slide: p.cur, step: p.step, steps: steps[p.cur], running: p.running, transition: p.transition };
    },
    next() {
      calls.push("next");
      if (p.running) p.step += 1;
      p.running = true;
    },
    seek(slide: number, step: number) {
      calls.push(`seek ${slide} ${step}`);
      p.cur = slide;
      p.step = step;
      p.running = false;
    },
  };
  return p;
}

function frameRig(opts: { fail?: boolean; overflow?: boolean } = {}) {
  const out: { msg: Record<string, unknown>; origin: string }[] = [];
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  const parent = { postMessage: (msg: Record<string, unknown>, origin: string) => out.push({ msg, origin }) };
  const player = fakePlayer([3, 0, 1]);
  const win = {
    parent,
    crypto: { randomUUID: () => "uuid-1" },
    document: { createElement: () => ({}), head: { append() {} } },
    pptxPlayer: player,
    addEventListener(type: string, fn: (e: unknown) => void) {
      listeners[type] = [...(listeners[type] ?? []), fn];
    },
  };
  const mounted: ArrayBuffer[] = [];
  const mount = {
    warm() {},
    async run(bytes: ArrayBuffer) {
      mounted.push(bytes);
      if (opts.overflow) throw new RangeError("Maximum call stack size exceeded");
      if (opts.fail) throw Error("convert");
      return { diagnostics: 0, ms: { load: 1, convert: 2, mount: 3 } };
    },
  };
  serve(win, mount);
  const hear = (data: unknown, source: unknown = parent) => {
    for (const fn of listeners.message ?? []) fn({ data, source });
  };
  return { out, listeners, parent, player, mounted, hear, win };
}
const sentTypes = (r: ReturnType<typeof frameRig>) => r.out.map((o) => o.msg.t);

/** A node with attributes and a tag, enough for scrub's walk. */
function node(tag: string, attrs: Record<string, string> = {}) {
  const el = {
    tag,
    removed: false,
    attrs: { ...attrs },
    get attributes() {
      return Object.entries(el.attrs).map(([name, value]) => ({ name, value }));
    },
    removeAttribute(name: string) {
      delete el.attrs[name];
    },
    remove() {
      el.removed = true;
    },
  };
  return el;
}

describe("frame: what a deck's markup may carry in", () => {
  it("ANIM-01 removes scripts, styles, frames and forms, event handlers, and every locator that is not inline data or a fragment", () => {
    const barred = [
      ...["script", "style", "link", "iframe", "object", "embed", "base", "meta", "form"],
      ...["animate", "set", "animateMotion", "animateTransform"],
    ].map((t) => node(t));
    const kept = [
      node("img", { src: "data:image/png;base64,AA", onerror: "x()", alt: "a" }),
      node("img", { src: "https://evil.example/a.png" }),
      node("video", { src: "blob:abc", poster: "//evil.example/p.png" }),
      node("a", { href: "javascript:alert(1)", "data-slide": "2" }),
      node("a", { href: "https://evil.example/" }),
      node("a", { href: "#slide-2" }),
      node("div", { style: "background:url(https://evil.example/x)", onclick: "x()" }),
      node("use", { "xlink:href": "file:///etc/passwd" }),
      node("rect", { fill: "url(https://evil.example/p)", stroke: "url(#local)", filter: "u\\72l(//evil.example/f)" }),
    ];
    const root = {
      querySelectorAll: (sel: string) => (sel === "*" ? kept : barred.filter((b) => sel.split(",").includes(b.tag))),
    };
    scrub(root);
    expect(barred.every((b) => b.removed)).toBe(true);
    expect(kept.map((k) => k.attrs)).toEqual([
      { src: "data:image/png;base64,AA", alt: "a" },
      {},
      { src: "blob:abc" },
      { "data-slide": "2" },
      {},
      { href: "#slide-2" },
      {},
      {},
      { stroke: "url(#local)" },
    ]);
  });

  it.each([
    ["a remote url()", "background:url(https://evil.example/x)", true],
    ["a protocol-relative url()", "background:url( '//evil.example/x' )", true],
    ["a url() spelled with CSS escapes", "background:u\\72l(https://evil.example/x)", true],
    ["a url() spelled with a hex escape and its space", "background:\\75 rl(https://evil.example/x)", true],
    ["a url() split by a comment", "background:url(/**/https://evil.example/x)", true],
    ["an @import", "@import 'https://evil.example/a.css';", true],
    ["an image-set()", "background:image-set('https://evil.example/x' 1x)", true],
    ["a cross-fade()", "background:cross-fade(url(#a), url(#b), 50%)", true],
    [
      "one remote url() among inline ones",
      "a{background:url(data:image/png;base64,AA)} b{background:url(//evil.example/x)}",
      true,
    ],
    ["inline data", "@font-face{font-family:f;src:url(data:font/woff2;base64,AAAA)} a{background:url(blob:x)}", false],
    ["a fragment reference", "url(#clip)", false],
    ["plain declarations", "color:red;font:12px sans-serif", false],
  ])("reaches: %s", (_name, css, bad) => {
    expect(reaches(css)).toBe(bad);
  });

  it("quiet takes a deck's own auto-advance and loop away, and leaves the rest of its show", () => {
    const data = { show: { useTimings: true, loop: true, keep: 1 } };
    quiet(data);
    expect(data.show).toEqual({ useTimings: false, loop: false, keep: 1 });
    const bare = {};
    quiet(bare);
    expect(bare).toEqual({ show: { useTimings: false, loop: false } });
  });
});

describe("frame: the sandboxed end", () => {
  it("says hello to its parent with a nonce, and posts the deck's counts when the bytes are mounted", async () => {
    const r = frameRig();
    expect(r.out).toEqual([{ msg: { t: "hello", nonce: "uuid-1" }, origin: "*" }]);
    const bytes = new ArrayBuffer(4);
    r.hear({ t: "deck", nonce: "uuid-1", bytes });
    await flush();
    expect(r.mounted).toEqual([bytes]);
    expect(r.out.at(-1)?.msg).toEqual({
      t: "ready",
      nonce: "uuid-1",
      slides: 3,
      steps: [3, 0, 1],
      diagnostics: 0,
      ms: { load: 1, convert: 2, mount: 3 },
    });
  });

  it("ANIM-02 reads a deck only from its parent, with its nonce, once", async () => {
    const r = frameRig();
    const bytes = new ArrayBuffer(4);
    r.hear({ t: "deck", nonce: "uuid-1", bytes }, {});
    r.hear({ t: "deck", nonce: "other", bytes });
    r.hear({ t: "deck", nonce: "uuid-1", bytes: "not bytes" });
    await flush();
    expect(r.mounted).toEqual([]);
    r.hear({ t: "deck", nonce: "uuid-1", bytes });
    r.hear({ t: "deck", nonce: "uuid-1", bytes });
    await flush();
    expect(r.mounted).toHaveLength(1);
  });

  it("a converter that overflows its stack on a deeply nested deck posts an error, not a ready", async () => {
    const r = frameRig({ fail: true, overflow: true });
    r.hear({ t: "deck", nonce: "uuid-1", bytes: new ArrayBuffer(1) });
    await flush();
    expect(sentTypes(r)).toEqual(["hello", "error"]);
  });

  it("a deck that fails to convert posts an error", async () => {
    const r = frameRig({ fail: true });
    r.hear({ t: "deck", nonce: "uuid-1", bytes: new ArrayBuffer(1) });
    await flush();
    expect(sentTypes(r)).toEqual(["hello", "error"]);
  });

  async function mounted() {
    const r = frameRig();
    r.hear({ t: "deck", nonce: "uuid-1", bytes: new ArrayBuffer(1) });
    await flush();
    r.out.length = 0;
    return r;
  }
  const go = (seq: number, how: string, slide: number, step: number) => ({
    t: "go",
    nonce: "uuid-1",
    seq,
    how,
    slide,
    step,
  });

  it("a seek is the player's instant seek, answered with the state it reports", async () => {
    const r = await mounted();
    r.hear(go(4, "seek", 0, 2));
    expect(r.player.calls).toEqual(["seek 0 2"]);
    expect(r.out).toEqual([
      {
        msg: { t: "state", nonce: "uuid-1", seq: 4, slide: 0, step: 2, steps: 3, running: false, transition: false },
        origin: "*",
      },
    ]);
  });

  it("a play starts the next build, counts it as in flight, and posts again when it ends", async () => {
    const r = await mounted();
    r.hear(go(5, "seek", 0, 1));
    r.out.length = 0;
    r.hear(go(6, "play", 0, 2));
    expect(r.player.calls.at(-1)).toBe("next");
    expect(r.out.map((o) => [o.msg.seq, o.msg.step, o.msg.running])).toEqual([[6, 2, true]]);
    r.player.running = false;
    r.player.step = 2;
    await vi.advanceTimersByTimeAsync(100);
    expect(r.out.map((o) => [o.msg.seq, o.msg.step, o.msg.running])).toEqual([
      [6, 2, true],
      [6, 2, false],
    ]);
  });

  it("a slide change in flight is not counted as a build", async () => {
    const r = await mounted();
    r.player.running = true;
    r.player.transition = "fade";
    r.hear(go(1, "play", 0, 3));
    expect(r.out.at(-1)?.msg).toMatchObject({ step: r.player.step, running: true, transition: true });
  });

  it.each([
    ["another nonce", { nonce: "x" }],
    ["a slide the deck does not have", { slide: 3 }],
    ["a negative step", { step: -1 }],
    ["an unknown way", { how: "goto" }],
    ["a seq that is not an integer", { seq: 1.5 }],
  ])("ANIM-02 a command with %s moves nothing", async (_name, over) => {
    const r = await mounted();
    r.hear({ ...go(1, "seek", 0, 1), ...over });
    expect(r.player.calls).toEqual([]);
    expect(r.out).toEqual([]);
  });

  it("a command before the deck is mounted, or from another window, moves nothing", async () => {
    const early = frameRig();
    early.hear(go(1, "seek", 0, 1));
    expect(early.player.calls).toEqual([]);
    const r = await mounted();
    r.hear(go(1, "seek", 0, 1), {});
    expect(r.player.calls).toEqual([]);
  });

  it("an error or an unhandled rejection in the frame is posted, and input never reaches the player", () => {
    const r = frameRig();
    for (const type of ["error", "unhandledrejection"]) for (const fn of r.listeners[type] ?? []) fn({});
    expect(sentTypes(r)).toEqual(["hello", "error", "error"]);
    const stopped: string[] = [];
    for (const type of ["keydown", "click", "wheel"])
      for (const fn of r.listeners[type] ?? []) fn({ stopImmediatePropagation: () => stopped.push(type) });
    expect(stopped).toEqual(["keydown", "click", "wheel"]);
  });
});
