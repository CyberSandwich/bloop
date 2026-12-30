// The live viewer's pure client parts: when a swipe's release steps, the pages a converted deck has, which live files the room
// screen shows itself. Project `node`.
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { allIn } from "../public/js/core/add-rows.js";
import { endCopy } from "../public/js/core/copy-ends.js";
import { BLANK, phoneCopy, plainEnd } from "../public/js/core/copy-phone.js";
import { endLine, screenCopy } from "../public/js/core/copy-screen.js";
import { pagesOf, reportBody, thumbOf } from "../public/js/core/demo.js";
import { openDeck } from "../public/js/core/live-pages.js";
import { converting, liveViewable, onStage, screenKey } from "../public/js/core/states.js";
import { decide, swipe } from "../public/js/core/swipe.js";
import { createLauncher } from "../public/js/launcher.js";
import { adopt, linked, phoneKey, remoteable } from "../public/js/phone/states.js";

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
const link = { kind: "link", id: "i9", url: "https://talks.example/", title: "Gains" };
const done = { slides: true, pdf: true, pages: 3, motion: false };
const live = { mode: "live", kind: "owner" } as const;

/** The phone's page module: what its api answers, and the pairing it saved. */
const phonePage = (answer: object, saved: () => string | null) =>
  vi.doMock("../public/js/phone/page.js", () => ({
    api: { get: async () => answer },
    c: { info: null },
    drop() {},
    pids: { get: saved },
    store: { get: () => null, remove() {} },
  }));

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
    expect(c.line).toBe("Waiting for Approval, the number is 42");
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
    ["a PDF, with a link after it", [deck(null, "pdf"), link], null, "open"],
    ["links alone", [link], null, "demo_open"],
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

  it("LINK-02 links alone are on the screen from the approval, since nothing opens or reports there", () => {
    const ctx = { link: "ok", errored: false, limited: false };
    expect(screenKey({ ...ctx, view: view([link], null, { state: "approved" }) } as never)).toBe("demo_open");
    expect(screenKey({ ...ctx, view: view([deck(null, "pdf"), link], null, { state: "approved" }) } as never)).toBe(
      "approved",
    );
  });

  it.each([
    ["a deck and a link", [deck(done), link], "open", true],
    ["a PDF and a link", [deck(null, "pdf"), link], "opening", true],
    ["a photo and a link", [deck(null, "image"), link], "open", true],
    ["a link alone", [link], "approved", true],
    ["no link", [deck(done)], "open", false],
    ["a link once the session is over", [link], "ended", false],
  ])("LINK-02 the phone's link rows ask the screen: %s", (_name, items, state, asks) => {
    expect(linked(view(items, null, { state }))).toBe(asks);
  });

  it.each([
    ["a video the screen shows", [deck(null, "video")], null, "open"],
    ["a deck the screen shows", [deck(done)], null, "open"],
    ["a deck opened in the app", [deck(done)], { via: "app" }, "open_fallback"],
  ])("a Download keeps the phone out of the fallback: %s", (_name, items, shown, key) => {
    const v = view(items, shown, { openMode: "download" });
    expect(phoneKey({ view: v, info: {}, canceled: false, error: null } as never)).toBe(key);
  });

  // Break: a phone that slept through the end woke to "This Code Has Expired".
  it.each([
    ["a session this phone saw running", view([deck(done)]), "ended"],
    ["a claim not yet approved", view([deck(done)], null, { state: "claimed" }), "expired"],
    ["no view at all", null, "expired"],
  ])("a dead pid reads by what the phone last saw: %s", (_name, v, key) => {
    expect(phoneKey({ view: v, info: {}, canceled: false, error: "expired" } as never)).toBe(key);
  });

  it("a guest is told to press Show once a file is ready and none is still on its way", () => {
    const told = (ready: boolean, ...states: string[]) =>
      allIn({ adds: states.map((state) => ({ state })), view: { staged: [{ ready }] } } as never);
    expect([told(true, "ready"), told(true, "ready", "refused"), told(true)]).toEqual([true, true, true]);
    expect(told(false, "ready")).toBe(false);
    for (const state of ["preparing", "uploading", "waiting", "checking"])
      expect(told(true, "ready", state), state).toBe(false);
  });

  // Break: the warning goes where no number was matched, or before Approve on a screen that is not registered.
  it("the phone says to select files only after a match; the warning stands without one, and once a file is ticked", () => {
    /** A live screen that is not registered, with these files ticked: its words, and whether Approve can be pressed. */
    const said = (selected: string[], matched: boolean) => {
      const info = { mode: "live", kind: "owner", registered: false };
      const v = { ...(view([], null, { state: "claimed", confirmed: matched }) as object), kind: "owner", staged: [] };
      const key = phoneKey({ view: v, info, files: [{ id: "f1" }], selected, canceled: false, error: null } as never);
      const copy = phoneCopy(key, { file: null, unregistered: true, matched });
      return [copy?.body, copy?.warn, copy?.actions.some((a) => a.id === "approve" && !a.disabled)];
    };
    const warning = "Only approve if you can see this screen in front of you";
    expect(said([], true)).toEqual(["Select files to show", BLANK.warn, false]);
    expect(said(["f1"], true)).toEqual([BLANK.body, warning, true]);
    expect(said([], false)).toEqual([BLANK.body, warning, false]);
    expect(said(["f1"], false)).toEqual([BLANK.body, warning, true]);
  });

  it("End before approval leaves no session seen; an approved view does, and the end keeps it", () => {
    const c = { pid: null, view: null, skew: 0, left: { ppt: false, download: false, shared: false } };
    const see = (state: string) => adopt(c, view([deck(done)], null, { state, now: 0 }), () => {});
    for (const state of ["claimed", "ended"]) see(state);
    expect(c.left.shared).toBe(false);
    for (const state of ["approved", "ended"]) see(state);
    expect(c.left.shared).toBe(true);
  });

  // A view after the end has no openMode: only the flags say what the PC was handed while the phone slept.
  it("Session Ended names a launch and a download the ended view alone reports", () => {
    const c = { pid: null, view: null, skew: 0, left: { ppt: false, download: false, shared: false } };
    adopt(c, view([deck(done)], null, { state: "ended", downloaded: true, launched: true, now: 0 }), () => {});
    expect([c.left.ppt, c.left.download]).toEqual([true, true]);
  });

  it.each([
    ["no session seen", [], "Bloop isn't sharing your files"],
    ["nothing left to do", ["view"], "Bloop has stopped sharing your files"],
    ["PowerPoint launched", ["protocol"], "Close the file on the room PC, Bloop has stopped sharing your files"],
    ["a download minted", ["download"], "Delete the download on the room PC, Bloop has stopped sharing your files"],
    [
      "PowerPoint, then its fallback download",
      ["protocol", "download"],
      "Close the file on the room PC and delete any download there, Bloop has stopped sharing your files",
    ],
  ])("Session Ended names only what the room PC was handed: %s", (_name, modes, line) => {
    const c = { pid: null, view: null, skew: 0, left: { ppt: false, download: false, shared: false } };
    for (const openMode of modes) adopt(c, view([deck(done)], null, { openMode, now: 0 }), () => {});
    expect(endCopy("ended", { file: null, left: c.left }).body).toBe(line);
  });

  it("a failed End is said until the session ends, then the end is, whichever answer came last", () => {
    const c = { pid: null, view: null, skew: 0, retry: () => {}, left: { ppt: false, download: false, shared: false } };
    adopt(c, view([deck(done)], null, { state: "ended", now: 0 }), () => {});
    expect(c.retry).toBeNull();
    const said = (key: "ended" | "error") => endCopy(key, { file: null, live: true, revoking: true }).title;
    expect([said("error"), said("ended")]).toEqual(["Session Didn't End", "Session Ended"]);
  });

  /** The phone's End over a running session, and what the page then heard: a failure's code or the new state. */
  async function phoneEnd(api: unknown, error: string | null = null) {
    const box = { addEventListener() {}, dataset: {} };
    vi.stubGlobal("addEventListener", () => {});
    vi.stubGlobal("document", { getElementById: () => ({ ...box, parentElement: box }) });
    onTestFinished(() => {
      vi.doUnmock("../public/js/phone/page.js");
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });
    const c = { pid: "ref.secret", view: view([deck(done)]), info: {}, canceled: false, error };
    vi.resetModules();
    vi.doMock("../public/js/phone/page.js", () => ({ api, c, drop() {}, home: "/" }));
    const { createActions } = await import("../public/js/phone/actions.js");
    const heard: string[] = [];
    const page = {
      render() {},
      setView: (v: { state: string }) => heard.push(v.state),
      fail: (code: string) => heard.push(code),
    };
    const { endSession } = createActions(page as never, { drop: {}, list: {}, letGo() {} } as never);
    return { end: endSession, heard };
  }

  // Break: End hung, the session ended, then the hung answer failed and "Session Didn't End" replaced the end.
  it.each([
    ["the session ended meanwhile", "expired", []],
    ["the session runs on", null, ["offline"]],
  ])("an End that fails late is said only over a running session: %s", async (_name, error, said) => {
    const { end, heard } = await phoneEnd({ post: async () => ({ ok: false, error: "offline" }) }, error);
    await end();
    expect(heard).toEqual(said);
  });

  // Break: the answer to End hung, and the phone stayed on the running session without a word.
  it("an End whose answer hangs is said after 10 seconds, and pressed again it ends", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { createApi } = await import("../public/js/core/api.js");
    let hangs = true;
    const fetch = (_: unknown, init?: RequestInit) =>
      hangs
        ? new Promise<Response>((_, reject) =>
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
          )
        : Promise.resolve(Response.json({ state: "ended" }, { headers: { "X-Bloop": "1" } }));
    const { end, heard } = await phoneEnd(createApi({ fetch: fetch as typeof globalThis.fetch }));
    void end();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(heard).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(heard).toEqual(["offline"]);
    hangs = false;
    await end();
    expect(heard).toEqual(["offline", "ended"]);
  });

  it.each(["offline", "error", "service_down", "network_blocked"] as const)(
    "a live session keeps End beside Try Again through %s",
    (key) => {
      expect(endCopy(key, { file: null, live: true }).actions.map((a) => a.id)).toEqual(["end", "retry"]);
    },
  );

  it("plain words, the dead ends' own not loaded, keep the way on a failure has", () => {
    const ways = (f: object) => plainEnd("offline", { file: null, ...f }).actions.map((a) => a.id);
    expect([ways({ again: true }), ways({ again: true, live: true }), ways({})]).toEqual([
      ["retry"],
      ["end", "retry"],
      [],
    ]);
  });

  // The chooser (phone/choose.js) stands the words in its own shell: a throw here stopped every render, so Approve
  // stayed off for the whole pairing.
  it("the phone draws while the chooser holds the page's words", async () => {
    const box = { classList: { toggle() {} }, dataset: {}, querySelector: () => null };
    vi.stubGlobal("addEventListener", () => {});
    vi.stubGlobal("document", { getElementById: () => box });
    const { draw } = await import("../public/js/phone/ends.js");
    expect(() => draw(BLANK, {} as never)).not.toThrow();
    vi.unstubAllGlobals();
  });

  it("a dead end's support mail names the room, and never the phone's secret", async () => {
    let mail = "";
    vi.stubGlobal("addEventListener", () => {});
    vi.stubGlobal("document", { getElementById: () => ({}) });
    vi.resetModules();
    vi.doMock("../public/js/core/message.js", () => ({
      message() {},
      mailLink: (_: unknown, to: string) => (mail = to),
    }));
    const { draw } = await import("../public/js/phone/ends.js");
    const c = { pid: "room-ref.the-secret", error: "service_down", fault: "internal" };
    draw(endCopy("service_down", { file: null }), c as never);
    vi.doUnmock("../public/js/core/message.js");
    vi.unstubAllGlobals();
    expect(decodeURIComponent(mail)).toMatch(/^Room: room-ref$/m);
    expect(decodeURIComponent(mail)).not.toContain("the-secret");
  });

  it("a saved pairing that is dead reads as an expired code, no pairing as no code", async () => {
    let saved: string | null = null;
    vi.stubGlobal("addEventListener", () => {});
    vi.stubGlobal("location", { search: "" });
    phonePage({ ok: false, error: "pairing_invalid" }, () => saved);
    const { createClaim } = await import("../public/js/phone/claim.js");
    const opened = async (pid: string | null) => {
      saved = pid;
      const failed: string[] = [];
      const page = { render() {}, fail: (code: string) => failed.push(code), setView() {} };
      const claim = createClaim(page, { list: { listOwn() {} }, link() {} });
      await claim.begin();
      return [failed, claim.typed()];
    };
    expect(await opened("ref.secret")).toEqual([["pairing_invalid"], false]);
    expect(await opened(null)).toEqual([["pairing_invalid"], true]);
    vi.doUnmock("../public/js/phone/page.js");
    vi.unstubAllGlobals();
  });

  it("an owner's live deck and photo have a remote, a guest's none, and only a deck is converting", () => {
    expect(remoteable(view([deck(done)]))).toBe(true);
    expect(remoteable(view([deck(null, "image")]))).toBe(true);
    expect(remoteable({ ...(view([deck(done)]) as object), kind: "guest" } as never)).toBe(false);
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

// Break: slides.json was read once, so one lost answer left the deck on its file card until a reload.
it("a deck whose first read got no answer is read again by itself, a few times, and once more at a step", async () => {
  vi.useFakeTimers();
  let up = false;
  let reads = 0;
  const index = JSON.stringify({ packs: { 480: 1 }, offsets: { 480: [[0, 1]] } });
  vi.stubGlobal("document", { createElement: () => ({ setAttribute() {}, getContext: () => null }) });
  vi.stubGlobal("createImageBitmap", async () => ({ width: 16, height: 9, close() {} }));
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("slides.json")) reads += 1;
    if (!up) throw new TypeError("Failed to fetch");
    return new Response(url.endsWith("slides.json") ? index : "x");
  });
  try {
    const open = () => openDeck("https://files.example/b/tok/", () => {}, 300);
    const brief = open().shot(1);
    await vi.advanceTimersByTimeAsync(100);
    up = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect([brief.ready, reads]).toEqual([true, 2]);

    up = false;
    reads = 0;
    const long = open();
    const first = long.shot(1);
    await vi.advanceTimersByTimeAsync(600_000);
    expect([first.failed, reads]).toEqual([true, 6]);
    up = true;
    long.retry(1);
    const again = long.shot(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(again.ready).toBe(true);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

describe("the room screen while something it needs is away", () => {
  afterEach(() => {
    for (const part of ["poll", "channel", "skip-ended"]) vi.doUnmock(`../public/js/core/${part}.js`);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** The page's own modules over stand-in elements, one per id. */
  const page = async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.resetModules();
    const node = () => {
      const on = new Set<string>();
      const toggle = (c: string, want = !on.has(c)) => void (want ? on.add(c) : on.delete(c));
      const own: Record<string | symbol, unknown> = {
        dataset: {},
        style: { setProperty() {}, removeProperty() {} },
        classList: {
          add: (c: string) => on.add(c),
          remove: (c: string) => on.delete(c),
          toggle,
          contains: (c: string) => on.has(c),
        },
        textContent: "",
        children: [],
        hidden: false,
        offsetParent: null,
        getAttribute: () => null,
      };
      return new Proxy(own, { get: (t, k) => (k in t ? t[k] : () => node()) }) as never;
    };
    const ids = new Map<string, HTMLElement>();
    const byId = (id: string) => ids.get(id) ?? (ids.set(id, node()).get(id) as HTMLElement);
    vi.stubGlobal("document", {
      getElementById: byId,
      createElement: node,
      createElementNS: node,
      createTextNode: node,
      addEventListener() {},
      body: node(),
      hidden: false,
      fonts: { ready: Promise.resolve() },
    });
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("self", globalThis);
    vi.stubGlobal("top", globalThis);
    vi.stubGlobal("location", { search: "", host: "x.test", origin: "https://x.test", protocol: "https:" });
    vi.stubGlobal("addEventListener", () => {});
    vi.stubGlobal("getComputedStyle", () => ({ display: "block" }));
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    vi.stubGlobal("setInterval", () => 0);
    const { s } = await import("../public/js/screen-state.js");
    return { s, byId };
  };
  const viewer = {
    warm() {},
    render() {},
    item: () => null,
    shown: () => null,
    at: () => 0,
    presentable: () => false,
    arriving: () => false,
  };
  const left = () => ({ ppt: false, downloads: [] });
  const launcher = { onView() {}, left, needsClick: () => false, spent: () => false };

  // Break: one ask was sent for a code; with no answer the expired one stayed on show.
  it("asks for its next code again, further apart, and takes the old one off once it has run out", async () => {
    const { s, byId } = await page();
    const { createPaint } = await import("../public/js/screen-paint.js");
    const paint = createPaint({ viewer, launcher } as never);
    const asks: number[] = [];
    const start = Date.now();
    s.channel = { send: () => asks.push(Date.now() - start) } as never;
    const show = (code: string) => {
      const expiresAt = Date.now() + 70_000;
      s.view = {
        state: "waiting",
        mode: "live",
        items: [],
        v: 1,
        code: { code, expiresAt, qrUrl: "https://x.test/a?c=ABC234" },
      } as never;
      paint.render();
    };
    show("ABC234");
    await vi.advanceTimersByTimeAsync(69_000);
    expect(byId("typed-code").textContent).toMatch(/ABC.?234/);
    await vi.advanceTimersByTimeAsync(1001);
    expect([byId("typed-code").textContent, byId("qr-panel").classList.contains("is-empty")]).toEqual(["", true]);
    await vi.advanceTimersByTimeAsync(110_000);
    const waits = asks.slice(1).map((at, i) => at - (asks[i] as number));
    expect(asks[0]).toBe(60_000);
    expect(asks.filter((at) => at < 120_000).length).toBeLessThanOrEqual(6);
    expect(asks.length).toBeGreaterThan(4);
    expect(Math.max(...waits)).toBeLessThanOrEqual(30_000);
    expect(waits[2]).toBeGreaterThan(waits[0] as number);

    show("XYZ789");
    expect(byId("typed-code").textContent).toMatch(/XYZ.?789/);
    expect(byId("qr-panel").classList.contains("is-empty")).toBe(false);
    const asked = asks.length;
    await vi.advanceTimersByTimeAsync(59_000);
    expect(asks.length).toBe(asked);
  });

  // Break: the rules for a failed start load on the first failure; when they could not, no other start was tried.
  it("goes on starting while the network is away, also when a part it asks for then cannot load", async () => {
    const { s } = await page();
    vi.doMock("../public/js/core/poll.js", () => {
      throw new TypeError("Failed to fetch dynamically imported module");
    });
    let starts = 0;
    vi.stubGlobal("fetch", async () => {
      starts += 1;
      throw new TypeError("Failed to fetch");
    });
    const { createBoot } = await import("../public/js/screen-boot.js");
    const paint = { render() {}, warm() {}, skipEnded() {} };
    createBoot({ viewer, launcher, residue: { clear() {}, forget() {} }, paint } as never).start();
    await vi.waitFor(() => expect(s.link).toBe("offline"));
    for (let n = 0; n < 15; n++) await vi.advanceTimersByTimeAsync(10_000);
    expect(starts).toBeGreaterThan(4);
    expect(starts).toBeLessThan(14);
  });

  /** The booted page in a session: its channel, its End, and a network that answers, fails or hangs. */
  const talk = async () => {
    const { s, byId } = await page();
    const net = { mode: "up" as "up" | "down" | "hangs" | "refuses", ends: 0 };
    let channel = { onLink(_: string) {}, onView(_: object) {} };
    vi.doMock("../public/js/core/channel.js", () => ({
      openChannel: (o: typeof channel) => {
        channel = o;
        const refresh = async () => {
          if (net.mode === "up" || net.mode === "refuses") o.onView(session("open"));
          return net.mode === "up";
        };
        return { send: () => true, stop() {}, refresh };
      },
      retryIn: () => 1000,
    }));
    vi.doMock("../public/js/core/skip-ended.js", () => ({ listen() {} }));
    const session = (state: string, left = 3_600_000, approvedAt = 1) => {
      const now = Date.now();
      return { state, mode: "live", items: [], v: 1, seq: 0, now, approvedAt, endsAt: now + left };
    };
    vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
      const ending = path.endsWith("/end");
      if (ending) net.ends++;
      const signal = init.signal as AbortSignal;
      if (net.mode === "hangs")
        return new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("aborted"))));
      if (net.mode === "down") return Promise.reject(new TypeError("Failed to fetch"));
      if (net.mode === "refuses" && ending)
        return Promise.resolve(Response.json({ code: "internal" }, { status: 500 }));
      const body = ending ? session("ended") : { sid: "ref.secret", view: session("open") };
      return Promise.resolve(Response.json(body, { headers: { "X-Bloop": "1" } }));
    });
    const press: (() => void)[] = [];
    Object.assign(byId("b-end"), { addEventListener: (_: string, run: () => void) => press.push(run) });
    const { createBoot } = await import("../public/js/screen-boot.js");
    const { keyNow } = await import("../public/js/screen-paint.js");
    const paint = { render() {}, warm() {}, skipEnded() {} };
    createBoot({ viewer, launcher, residue: { clear() {}, forget() {} }, paint } as never).start();
    await vi.waitFor(() => expect(s.channel).not.toBeNull());
    return {
      net,
      session,
      wait: (ms: number) => vi.advanceTimersByTimeAsync(ms),
      link: (to: string) => channel.onLink(to),
      view: (v: object) => channel.onView(v),
      end: () => press[0]?.(),
      /** Whether the session's slide shows. */
      slide: () => !["offline", "ended", "waiting", "error"].includes(keyNow()),
    };
  };
  const HOLD = 5 * 60_000;

  // Break: a gap in the network blanks a talk whose slide is loaded; or the slide outstays five minutes, the session's
  // end, or the news that comes with the link.
  it("a session's slide stays through five minutes offline and no longer, never past the session's end", async () => {
    const { link, view, session, wait, slide } = await talk();
    link("offline");
    await wait(HOLD - 10_000);
    link("offline");
    await wait(9_999);
    expect(slide()).toBe(true);
    await wait(1);
    expect(slide()).toBe(false);

    for (const news of ["ended", "waiting"]) {
      link("ok");
      view(session("open"));
      link("offline");
      await wait(10_000);
      expect(slide()).toBe(true);
      link("ok");
      view(session(news));
      expect(slide()).toBe(false);
      link("offline");
      expect(slide()).toBe(false);
    }

    link("ok");
    view(session("open", 5000));
    link("offline");
    await wait(5000);
    expect(slide()).toBe(false);
  });

  // Break: gaps with no news between them add up, or a new gap has only what the last one left.
  it("each gap counts from its own start, and one with no news between is the same gap", async () => {
    const { link, view, session, wait, slide } = await talk();
    link("offline");
    await wait(HOLD - 1000);
    link("ok");
    link("offline");
    await wait(1000);
    expect(slide()).toBe(false);
    link("ok");
    view(session("open"));
    link("offline");
    await wait(HOLD - 1);
    expect(slide()).toBe(true);
  });

  // Break: the timer stood still while the PC slept, and the slide is up for the rest of the five minutes on waking.
  it("a PC that slept through the hold shows no slide once awake", async () => {
    const { link, wait, slide } = await talk();
    link("offline");
    await wait(10_000);
    vi.setSystemTime(Date.now() + HOLD);
    await wait(1000);
    expect(slide()).toBe(false);
  });

  // Break: End waits for the server with the slide up; or an End it did not take is lost, and the slide comes back.
  it.each([
    ["with the link up", "up", false],
    ["held, on a network that hangs", "hangs", true],
    ["held, on one that fails", "down", true],
    ["before the page noticed, on a network that hangs", "hangs", false],
    ["with a server that refuses it", "refuses", false],
  ] as const)("End on the screen takes the slide off at once and for good, %s", async (_, mode, held) => {
    const { net, link, view, session, wait, end, slide } = await talk();
    net.mode = mode;
    if (held) link("offline");
    expect(slide()).toBe(true);
    end();
    expect(slide()).toBe(false);
    await wait(60_000);
    expect(slide()).toBe(false);
    net.mode = "up";
    const before = net.ends;
    link("ok");
    view(session("open"));
    expect(slide()).toBe(false);
    await wait(15_000);
    expect(slide()).toBe(false);
    expect(net.ends).toBeGreaterThan(before);
    // Another session on this screen is not the one End was for.
    const sent = net.ends;
    view(session("open", 3_600_000, 2));
    expect(slide()).toBe(true);
    await wait(60_000);
    expect(net.ends).toBe(sent);
  });

  // Break: a network without the file host shows no slide; or one with it gets a second socket, or files from the main host.
  it.each([
    ["answers", async () => new Response(null, { status: 204 }), [{}]],
    ["hangs", () => new Promise<Response>(() => {}), [{}, { fo: "main" }]],
    ["is a page of the network's own", async () => new Response("<p>Log in</p>"), [{}, { fo: "main" }]],
  ])("FO-01 the file host %s: what the screen's hellos say", async (_, answer, said) => {
    const { s } = await page();
    const hellos: object[] = [];
    const view = { state: "waiting", mode: "live", items: [], v: 1, now: Date.now(), code: null };
    vi.stubGlobal(
      "WebSocket",
      class {
        onopen() {}
        onmessage(_: object) {}
        close() {}
        constructor() {
          queueMicrotask(() => this.onopen());
        }
        send(frame: string) {
          const { v, t, sid, ...more } = JSON.parse(frame);
          if (t !== "hello") return;
          hellos.push(more);
          queueMicrotask(() => this.onmessage({ data: JSON.stringify({ v, t: "state", view }) }));
        }
      },
    );
    vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
      if (path === "https://files.example.test/fo/ping")
        return Promise.race([
          answer(),
          new Promise((_, no) => init.signal?.addEventListener("abort", () => no(new Error("aborted")))),
        ]);
      const made = { sid: "ref.secret", view, fo: "https://files.example.test" };
      return Promise.resolve(Response.json(made, { headers: { "X-Bloop": "1" } }));
    });
    const { createBoot } = await import("../public/js/screen-boot.js");
    const paint = { render() {}, warm() {}, skipEnded() {} };
    createBoot({ viewer, launcher, residue: { clear() {}, forget() {} }, paint } as never).start();
    await vi.waitFor(() => expect(hellos).not.toEqual([]));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(hellos).toEqual(said);
    expect(s.link).toBe("ok");
    s.channel?.stop();
  });

  // Break: a link request with no answer is waited on for good, or not made again: the slide never comes.
  it("a deck's link that gets no answer in 10 s is asked for again at the next command, not before", async () => {
    await page();
    for (const name of ["Element", "HTMLVideoElement", "IntersectionObserver"]) vi.stubGlobal(name, ResizeObserver);
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {} }));
    const post = vi.fn((_, init) => new Promise((_, no) => init.signal.addEventListener("abort", no)));
    vi.stubGlobal("fetch", post);
    const { createApi } = await import("../public/js/core/api.js");
    const { createViewer } = await import("../public/js/viewer.js");
    const links = createLauncher({ api: createApi(), sid: () => "ref.secret", onChange() {} } as never);
    const stage = createViewer({ relink: async () => "failed", bundle: links.bundle, onChange() {} });
    for (const [i, asks] of [1, 1, 2].entries()) {
      const shown = { item: "i1", page: i + 1, present: false };
      const view = { ...live, state: "open", items: [deck(done)], shown, v: i, approvedAt: 1 } as never;
      links.onView(view);
      stage.render(view);
      expect(post).toHaveBeenCalledTimes(asks);
      await vi.advanceTimersByTimeAsync(6_000);
    }
    // The viewer's own lazy parts land while the page still stands.
    await vi.dynamicImportSettled();
  });

  // Break: the list or the card throws on an item of a kind the page does not know, and the slides beside it are gone too.
  it.each(["other", "widget"])("an item of kind %j stands as a card, and the slides beside it turn", async (kind) => {
    await page();
    for (const name of ["Element", "HTMLVideoElement", "IntersectionObserver"]) vi.stubGlobal(name, ResizeObserver);
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {} }));
    const { createViewer } = await import("../public/js/viewer.js");
    const [relink, bundle] = [vi.fn(async () => "failed" as const), vi.fn(async () => null)];
    const drawn: (string | undefined)[] = [];
    const stage = createViewer({ relink, bundle, onChange() {}, drawn: (v) => void drawn.push(v.shown?.item) });
    const game = { kind, id: "i2", title: "Board Game" };
    const at = (item: string, n: number, v: number, items: object[] = [deck(done), link, game]) => {
      const shown = { item, page: n, present: true };
      stage.render({ ...live, state: "open", items, shown, v, approvedAt: 1, awaits: true } as never);
      return stage.shown();
    };
    expect(at("i2", 1, 1)).toMatchObject({ item: "i2", page: 1, present: false });
    expect([stage.presentable(), stage.arriving(), new Set(drawn)]).toEqual([false, false, new Set(["i2"])]);
    expect([relink.mock.calls, bundle.mock.calls]).toEqual([[], []]);
    expect(at("i1", 2, 2)).toMatchObject({ item: "i1", page: 2 });
    // The next session holds it alone.
    stage.render(null);
    expect(at("i2", 1, 3, [game])).toMatchObject({ item: "i2", page: 1, present: false });
    await vi.dynamicImportSettled();
  });

  // Break: the network goes before the polling part was ever loaded, and the phone counts on as if connected.
  it("a phone that loses its network before it ever polled says so", async () => {
    await page();
    vi.doMock("../public/js/core/poll.js", () => {
      throw new TypeError("Failed to fetch dynamically imported module");
    });
    const socket = class {
      onclose() {}
      send() {}
      close() {}
      constructor() {
        queueMicrotask(() => this.onclose());
      }
    };
    vi.stubGlobal("WebSocket", socket);
    const link = vi.fn();
    const value = { ...live, state: "open", room: { registered: true }, choices: null, dropMaxBytes: 1 };
    phonePage({ ok: true, value }, () => "ref.secret");
    const { createClaim } = await import("../public/js/phone/claim.js");
    await createClaim({ render() {}, fail() {}, setView() {} }, { list: { listOwn() {} }, link }).begin();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(link.mock.calls.at(-1)).toEqual(["offline"]);
    vi.doUnmock("../public/js/phone/page.js");
  });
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

describe("Session Ended names every file left in Downloads", () => {
  it.each([
    ["one", ["A.pptx"], "A.pptx"],
    ["two, one of them fetched twice", ["A.pptx", "B.pdf", "A.pptx"], "A.pptx and B.pdf"],
    ["three", ["A.pptx", "B.pdf", "C.jpg"], "A.pptx and 2 more"],
  ])("%s", (_name, files, names) => {
    const launcher = createLauncher({ startDownload() {}, onChange() {} } as never);
    for (const [i, file] of files.entries())
      launcher.launch({ protocol: null, pdf: null, view: null, download: `/f/${i}/${file}` });
    expect(endLine(null, launcher.left())).toBe(`Delete ${names} from Downloads before you leave`);
    launcher.reset();
    expect(endLine(null, launcher.left())).toBe("");
  });
});
