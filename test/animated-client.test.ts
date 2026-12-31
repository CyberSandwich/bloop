// The animated view's two ends (r17 stage 1, lane L4): core/animated.js (the screen's end) and player/frame.js (the
// sandboxed frame's end), each with a fake of its peer. No page. Project `node`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The browser modules are loaded by a built path: the test project's types have no DOM, which they are written against.
const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/${name}.js`);
const { open } = await load("core/animated");
const { serve, scrub, reaches, pictures } = await load("player/frame");

// Slide 0 has two builds and an auto first group, slide 1 is hidden, slide 2 has one build.
const TIMING = [{ clicks: 2, auto: true }, { clicks: 0, hidden: true }, { clicks: 1 }];

const READY = { slides: 3, steps: [3, 0, 1], diagnostics: 0 };

/** A zip's end record and central directory only: one 1-byte-named entry per declared unpacked size. */
function zip(sizes: number[], end: { count?: number; trailing?: number } = {}) {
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
  v.setUint16(at + 8, end.count ?? sizes.length, true);
  v.setUint16(at + 10, end.count ?? sizes.length, true);
  v.setUint32(at + 12, sizes.length * entry, true);
  return buf;
}

describe("animated: the deck's zip is bounded before the converter sees it", () => {
  it.each([
    ["a small deck", zip([10, 20]), true],
    ["more entries than the cap", zip(new Array(10_001).fill(1)), false],
    ["declared unpacked size over the cap", zip([536_870_912, 1]), false],
    ["a zip64 sentinel size", zip([0xffffffff]), false],
    ["a directory that holds fewer entries than the end record counts", zip([1, 1], { count: 3 }), false],
    ["bytes after the end record", zip([1], { trailing: 1 }), false],
  ])("a deck with %s", async (_name, buffer, ok) => {
    const { handle, events } = start();
    zipBytes = buffer;
    handle.go(1, 0);
    fromFrame({ t: "hello" });
    await flush();
    // A deck past the caps falls to images and is never sent to the frame.
    expect(events.fail).toEqual(ok ? [] : ["limits"]);
    expect(decks()).toHaveLength(ok ? 1 : 0);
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
let frame: ReturnType<typeof fakeFrame>;
let zipBytes: ArrayBuffer;

beforeEach(() => {
  vi.useFakeTimers();
  zipBytes = zip([10]);
  handlers = [];
  listened = [];
  frame = fakeFrame();
  vi.stubGlobal("document", { createElement: () => frame });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("addEventListener", (t: string, fn: (e: unknown) => void) => {
    listened.push(t);
    handlers.push(fn);
  });
  vi.stubGlobal("removeEventListener", (_t: string, fn: (e: unknown) => void) => {
    handlers = handlers.filter((h) => h !== fn);
  });
  vi.stubGlobal("fetch", async () => ({
    ok: true,
    status: 200,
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
  const events = { fail: [] as string[] };
  const handle = open(BUNDLE, timing, { host: { append() {} }, title: "Animated slides" });
  handle.onFail = (r: string) => events.fail.push(r);

  return { handle, events };
}
const decks = () => frame.sent.filter((s) => s.msg.t === "deck");
const commands = () => frame.sent.filter((s) => s.msg.t === "go").map((s) => s.msg);

/** The deck is fetched, the frame says hello and the player reports the deck's slides. */
async function ready() {
  const s = start();
  s.handle.go(1, 0);
  fromFrame({ t: "hello" });
  await flush();
  fromFrame({ t: "ready", ...READY });
  return s;
}

describe("animated: the frame and who may speak", () => {
  it("ANIM-01 the iframe is sandboxed, inert, titled and loads the player from the bundle's own origin", () => {
    start();
    expect(frame.attrs).toEqual({ sandbox: "allow-scripts", inert: "" });
    expect(frame.title).toBe("Animated slides");
    expect(frame.src).toBe("https://files.example.test/x/player");
    // No popups or top navigation (a deck's hyperlink moves nothing outside the frame), and no key, wheel or touch
    // input for the player: the page listens for messages only.
    expect(listened).toEqual(["message"]);
  });

  it("ANIM-02 a hello from another window, or from an origin that is not the sandbox's, is dropped", async () => {
    const { handle, events } = start();
    handle.go(1, 0);
    deliver({ t: "hello", nonce: NONCE }, { source: {} });
    deliver({ t: "hello", nonce: NONCE }, { origin: "https://files.example.test" });
    deliver({ t: "hello", nonce: NONCE }, { source: null });
    await flush();
    expect(decks()).toEqual([]);
    fromFrame({ t: "hello" });
    await flush();
    expect(decks()).toHaveLength(1);
    // An unknown type, a missing or oversized nonce and a malformed state are dropped without ending the frame.
    fromFrame({ t: "ready", ...READY });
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
    // A message with another nonce than the frame's hello is dropped.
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
});

describe("animated: timing and agreement", () => {
  it("ANIM-06 convert and mount over 10 s fail, counted from the bytes sent; no hello or no state fails too", async () => {
    const { handle, events } = start();
    handle.go(1, 0);
    fromFrame({ t: "hello" });
    await flush();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(events.fail).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(events.fail).toEqual(["ready"]);

    // A frame that never says hello fails after 10 s from the first go.
    frame = fakeFrame();
    const silent = start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(silent.events.fail).toEqual([]);
    silent.handle.go(1, 0);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(silent.events.fail).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(silent.events.fail).toEqual(["hello"]);

    // A command with no state within 2 s fails.
    frame = fakeFrame();
    const mute = await ready();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(mute.events.fail).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(mute.events.fail).toEqual(["ack"]);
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

function frameRig() {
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
      return 0;
    },
  };
  serve(win, mount);
  const hear = (data: unknown, source: unknown = parent) => {
    for (const fn of listeners.message ?? []) fn({ data, source });
  };
  return { out, player, mounted, hear };
}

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
    ["a url() spelled with CSS escapes", "background:u\\72l(https://evil.example/x)", true],
    ["an @import", "@import 'https://evil.example/a.css';", true],
    ["inline data", "@font-face{font-family:f;src:url(data:font/woff2;base64,AAAA)} a{background:url(blob:x)}", false],
  ])("reaches: %s", (_name, css, bad) => {
    expect(reaches(css)).toBe(bad);
  });

  it("ANIM-01 only a plain picture gets an address of the frame's own, typed as itself, and it ends with the document", () => {
    const live = new Map<string, Blob>();
    let hide = () => {};
    const url = pictures({
      Blob,
      URL: {
        createObjectURL(blob: Blob) {
          const name = `blob:null/${live.size}`;
          live.set(name, blob);
          return name;
        },
        revokeObjectURL: (name: string) => live.delete(name),
      },
      addEventListener(type: string, fn: () => void) {
        if (type === "pagehide") hide = fn;
      },
    });
    const store = { bytes: (id: string) => (id === "gone" ? null : new Uint8Array(3)) };
    const kinds = ["image/png", "image/jpeg", "image/gif", "image/webp"];
    expect(kinds.map((mime) => url({ id: "a", mime }, store))).toEqual(kinds.map((_, i) => `blob:null/${i}`));
    expect([...live.values()].map((b) => [b.type, b.size])).toEqual(kinds.map((mime) => [mime, 3]));
    for (const mime of ["image/svg+xml", "text/html", "text/javascript", "image/png;x", "image/tiff", "video/mp4"])
      expect(url({ id: "a", mime }, store), mime).toBe("");
    expect(url({ id: "gone", mime: "image/png" }, store)).toBe("");
    hide();
    expect(live.size).toBe(0);
  });
});

describe("frame: the sandboxed end", () => {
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
    // A command before the deck is mounted, or from another window, moves nothing.
    const early = frameRig();
    early.hear(go(1, "seek", 0, 1));
    expect(early.player.calls).toEqual([]);
    r.hear(go(1, "seek", 0, 1), {});
    expect(r.player.calls).toEqual([]);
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

  it.each([
    ["another nonce", { nonce: "x" }],
    ["an unknown way", { how: "goto" }],
  ])("ANIM-02 a command with %s moves nothing", async (_name, over) => {
    const r = await mounted();
    r.hear({ ...go(1, "seek", 0, 1), ...over });
    expect(r.player.calls).toEqual([]);
    expect(r.out).toEqual([]);
  });
});
