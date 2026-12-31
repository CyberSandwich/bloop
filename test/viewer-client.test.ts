// The live viewer's client parts: the report it sends, how a session ends on the phone and the screen, and the room screen
// while something it needs is away. Project `node`.
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { endCopy } from "../public/js/core/copy-ends.js";
import { plainEnd } from "../public/js/core/copy-phone.js";
import { endLine } from "../public/js/core/copy-screen.js";
import { reportBody } from "../public/js/core/demo.js";
import { watch } from "../public/js/core/health.js";
import { openDeck } from "../public/js/core/live-pages.js";
import { createLauncher } from "../public/js/launcher.js";
import { adopt, leave } from "../public/js/phone/states.js";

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

describe("a screen's report", () => {
  const shown = { item: "i1", page: 2, present: false };
  it.each([["builds are carried as the viewer has them", { ...shown, step: 2, steps: 5 }, { step: 2, steps: 5 }]])(
    "REL-13 carries the view's version as `base`: %s",
    (_name, body, builds) => {
      expect(reportBody(body, 7, { v: 4 })).toEqual({ ...body, ...builds, seq: 7, base: 4 });
    },
  );
});

describe("a session's end on the phone", () => {
  const view = (items: object[], shown: object | null = null, extra: object = {}) =>
    ({ ...live, state: "open", items, shown, ...extra }) as never;

  // A view after the end has no openMode: only its flags say what the PC was handed while the phone slept.
  it.each([
    ["nothing left to do", ["view"], "You can close this page", {}],
    ["PowerPoint launched", ["protocol"], "Close the file on the room PC", {}],
    ["a download minted", ["download"], "Delete the file on the room PC", {}],
    ["a launch the ended view alone reports", [], "Close the file on the room PC", { launched: true }],
    ["a download the ended view alone reports", [], "Delete the file on the room PC", { downloaded: true }],
  ])("Session Ended names only what the room PC was handed: %s", (_name, modes, line, flags) => {
    const c = { pid: null, view: null, skew: 0, left: { ppt: false, download: false } };
    for (const openMode of modes) adopt(c, view([deck(done)], null, { openMode, now: 0 }), () => {});
    // The ended view carries no file.
    adopt(c, view([], null, { state: "ended", now: 0, ...flags }), () => {});
    expect(endCopy("ended", { file: null, left: c.left }).body).toBe(line);
  });

  // Break: with no button on a result, the phone comes back to a pairing that is over; or Back leaves its claim on the
  // screen, or loses the pairing that End still needs.
  it("an end drops the pairing by itself, and Back cancels a claim alone", async () => {
    const at = (state: string) => ({
      ...{ pid: "room.phone", canceled: false, leaving: false, skew: 0 },
      left: { ppt: false, download: false },
      view: view([], null, { state, now: 0 }),
    });
    for (const state of ["ended", "claimed"]) {
      const drop = vi.fn();
      adopt(at(state), view([], null, { state, now: 0 }), drop);
      expect(drop.mock.calls).toEqual(state === "ended" ? [["room.phone"]] : []);
    }
    const back = async (state: string, ok = true) => {
      const io = { cancel: vi.fn(async () => ({ ok })), drop: vi.fn(), assign: vi.fn() };
      await leave(at(state), io, "/about");
      return [io.cancel.mock.calls.length, io.drop.mock.calls.length, io.assign.mock.calls];
    };
    expect(await back("claimed")).toEqual([1, 1, [["/about"]]]);
    expect(await back("claimed", false)).toEqual([1, 0, [["/about"]]]);
    expect(await back("open")).toEqual([0, 0, [["/about"]]]);
  });

  /** The phone's End over a running session, and what the page then heard: a failure's code or the new state. */
  async function phoneEnd(api: unknown, error: string | null = null) {
    const box = { addEventListener() {}, dataset: {} };
    const online: (() => void)[] = [];
    vi.stubGlobal("addEventListener", (type: string, run: () => void) => type === "online" && online.push(run));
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
      fail: (code: string, retry?: () => void) => {
        Object.assign(c, { retry });
        heard.push(code);
      },
    };
    const actions = createActions(page as never, { drop: {}, list: {}, letGo() {} } as never);
    return { end: actions.endSession, ending: actions.ending, ready: actions.readyEnd, heard, online };
  }

  // Break: End tapped with the line down stayed unsent, and the files stood on the room's screen.
  it("an End that found no line goes again when the line is back", async () => {
    let down = true;
    const post = async () => (down ? { ok: false, error: "offline" } : { ok: true, value: { state: "ended" } });
    const { end, heard, online } = await phoneEnd({ post });
    await end();
    down = false;
    for (const run of online) run();
    await vi.waitFor(() => expect(heard).toEqual(["offline", "ended"]));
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
    const { end, ending, heard } = await phoneEnd(createApi({ fetch: fetch as typeof globalThis.fetch }));
    void end();
    // Break: ten seconds with nothing new on the phone, so it is pressed again or put away.
    expect(ending()).toBe(true);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(heard).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(heard).toEqual(["offline"]);
    hangs = false;
    await end();
    expect(heard).toEqual(["offline", "ended"]);
  });

  it.each(["offline"] as const)("a live session keeps End beside Try Again through %s", (key) => {
    expect(endCopy(key, { file: null, live: true }).actions.map((a) => a.id)).toEqual(["end", "retry"]);
    // Plain words, the dead ends' own not loaded, keep the way on a failure has.
    const ways = (f: object) => plainEnd(key, { file: null, ...f }).actions.map((a) => a.id);
    expect([ways({ again: true }), ways({ again: true, live: true }), ways({})]).toEqual([
      ["retry"],
      ["end", "retry"],
      [],
    ]);
  });

  it("a dead end's support mail names the room, and never the phone's secret", async () => {
    let mail = "";
    vi.stubGlobal("addEventListener", () => {});
    const part = { classList: { toggle() {} }, setAttribute() {}, append() {}, before() {}, remove() {} };
    const made = () => part;
    vi.stubGlobal("document", { getElementById: made, createElement: made, createElementNS: made });
    vi.resetModules();
    vi.doMock("../public/js/core/message.js", () => ({
      message: (_: unknown, __: unknown, ___: unknown, to: string) => (mail = to),
    }));
    vi.doMock("../public/js/core/mark.js", () => ({ floatMark() {} }));
    vi.doMock("../public/js/core/sheet.js", () => ({ styled() {} }));
    const { draw } = await import("../public/js/phone/ends.js");
    const c = { pid: "room-ref.the-secret", error: "service_down", fault: "internal" };
    draw(endCopy("service_down", { file: null }), c as never);
    for (const name of ["message", "mark", "sheet"]) vi.doUnmock(`../public/js/core/${name}.js`);
    vi.unstubAllGlobals();
    expect(decodeURIComponent(mail)).toMatch(/^Room: room-ref$/m);
    expect(decodeURIComponent(mail)).not.toContain("the-secret");
  });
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

// Break: one page either side was kept, so with the network gone the second step forward lost the slide.
it("the pages read ahead are drawn with the network gone", async () => {
  let up = true;
  const offsets = { 480: Array.from({ length: 13 }, (_, n) => [n, 1]) };
  vi.stubGlobal("document", { createElement: () => ({ setAttribute() {}, getContext: () => null }) });
  vi.stubGlobal("createImageBitmap", async () => ({ width: 16, height: 9, close() {} }));
  vi.stubGlobal("fetch", async (url: string) => {
    if (!up) throw new TypeError("Failed to fetch");
    return new Response(url.endsWith("slides.json") ? JSON.stringify({ packs: { 480: 1 }, offsets }) : "x");
  });
  try {
    const reader = openDeck("https://files.example/b/tok/", () => {}, 300);
    const first = reader.shot(1);
    await vi.waitFor(() => expect(first.ready).toBe(true));
    await reader.ahead(1);
    up = false;
    // Ten, as the public texts say: the eleventh page is there, the twelfth was never read.
    const last = reader.shot(11);
    await vi.waitFor(() => expect(last.ready).toBe(true));
    const beyond = reader.shot(12);
    await vi.waitFor(() => expect(beyond.failed).toBe(true));
  } finally {
    vi.unstubAllGlobals();
  }
});

// Break: a socket heard lately was trusted, so after a change of network the phone waited on a dead one.
it("a socket that does not answer is replaced at once, however lately it was heard", () => {
  vi.useFakeTimers();
  let replaced = 0;
  const heard = Date.now();
  const health = watch({
    ws: { send() {} } as never,
    heard: () => heard - 1000,
    hidden: () => false,
    drop() {},
    replace: () => {
      replaced += 1;
    },
  });
  try {
    health.probe();
    vi.advanceTimersByTime(3000);
    expect(replaced).toBe(1);
  } finally {
    health.stop();
    vi.useRealTimers();
  }
});

describe("the room screen while something it needs is away", () => {
  afterEach(() => {
    for (const part of ["poll", "channel", "skip-ended"]) vi.doUnmock(`../public/js/core/${part}.js`);
    vi.doUnmock("../public/js/screen-renew.js");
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
        get parentElement() {
          return node();
        },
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
      querySelectorAll: () => [],
      addEventListener() {},
      body: node(),
      hidden: false,
      fonts: { ready: Promise.resolve() },
    });
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("self", globalThis);
    vi.stubGlobal("top", globalThis);
    vi.stubGlobal("location", { search: "", host: "x.test", origin: "https://x.test", protocol: "https:" });
    vi.stubGlobal("devicePixelRatio", 1);
    vi.stubGlobal("addEventListener", () => {});
    vi.stubGlobal("getComputedStyle", () => ({ display: "block" }));
    // Boxes and densities, in a page without either.
    vi.doMock("../public/js/screen-qr.js", () => ({ fitQr() {}, watchRoom() {} }));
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
    base: () => 0,
    shown: () => null,
    at: () => 0,
    rests: () => false,
    waits: () => false,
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
      const expiresAt = Date.now() + 100_000;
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
    await vi.advanceTimersByTimeAsync(99_000);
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

  // Break: a question or a wheel on the Screen cannot be reported from it, as only files and the audience's words could.
  it("Report stands beside every kind of item on a live Screen, and not once the session is over", async () => {
    const { s } = await page();
    const { reportLink } = await import("../public/js/screen-state.js");
    const { createPaint } = await import("../public/js/screen-paint.js");
    let item: { kind: string; id: string } | null = null;
    const paint = createPaint({ viewer: { ...viewer, item: () => item, park() {} }, launcher } as never);
    s.link = "ok";
    s.sid = "room.secret";
    const offers = (state: string) => {
      s.view = { state, mode: "live", approvedAt: 5, items: item ? [item] : [], shown: null, v: 1 } as never;
      paint.render();
      return !reportLink.hidden;
    };
    const kinds = [
      { kind: "file", id: "i1", name: "a.pptx", type: "pptx", show: "deck" },
      { kind: "module", id: "i1", module: "poll" },
    ];
    for (const one of kinds) {
      item = one;
      expect([offers("open"), offers("ended")], JSON.stringify(one)).toEqual([true, false]);
    }
    // Break: the form opens on whatever stands there by the time it is sent.
    const set = vi.fn();
    reportLink.setAttribute = set;
    item = { kind: "file", id: "i7" };
    offers("open");
    expect(set).toHaveBeenLastCalledWith("href", "/report?s=room&on=5.i7");
  });

  // Break: the rules for a failed start load on the first failure; when they could not, no other start was tried.
  it("goes on starting while the network is away, also when a part it asks for then cannot load", async () => {
    const { s } = await page();
    vi.doMock("../public/js/core/poll.js", () => {
      throw new TypeError("Failed to fetch dynamically imported module");
    });
    let starts = 0;
    let online = () => {};
    vi.stubGlobal("addEventListener", (type: string, run: () => void) => {
      if (type === "online") online = run;
    });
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
    // The line is back: one start at once, however often it is said, or there are two screens.
    const before = starts;
    for (let n = 0; n < 3; n++) online();
    await vi.advanceTimersByTimeAsync(100);
    expect(starts).toBe(before + 1);
  });

  /** The booted page in a session: its channel, its End, and a network that answers, fails or hangs. */
  const talk = async () => {
    const { s, byId } = await page();
    const net = { mode: "up" as "up" | "down" | "hangs" | "refuses", ends: 0, state: "open" };
    let channel = { onLink(_: string) {}, onView(_: object) {} };
    vi.doMock("../public/js/core/channel.js", () => ({
      openChannel: (o: typeof channel) => {
        channel = o;
        const refresh = async () => {
          if (net.mode === "up" || net.mode === "refuses") o.onView(session(net.state));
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
    // End asks first; here the answer is always yes.
    vi.doMock("../public/js/core/ask.js", () => ({ ask: async () => "End Session" }));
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

    // Each gap counts from its own start, and one with no news between is the same gap.
    link("ok");
    view(session("open"));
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

    // A PC that slept through the hold shows no slide once awake.
    link("ok");
    view(session("open"));
    link("offline");
    await wait(10_000);
    vi.setSystemTime(Date.now() + HOLD);
    await wait(1000);
    expect(slide()).toBe(false);
  });

  // Break: the page is renewed under a talk, or by what it last heard and not by what the server says.
  it("a release renews the page while it waits, never in a session, and only once the server says so", async () => {
    const HOURLY = 3_600_000 + 5 * 60_000;
    const { renewAfterRelease } =
      await vi.importActual<typeof import("../public/js/screen-renew.js")>("../public/js/screen-renew.js");
    const held = new Map<string, string>();
    const area = { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => held.set(k, v) };
    vi.doMock("../public/js/screen-renew.js", () => ({
      renewAfterRelease(o: Parameters<typeof renewAfterRelease>[0]) {
        const every = (run: () => void, ms: number) => {
          const next = () => setTimeout(() => (run(), next()), ms);
          return next();
        };
        vi.stubGlobal("setInterval", every);
        const url = "https://x.test/v/aaaa/js/screen-renew.js";
        renewAfterRelease({ ...o, url, load: async () => true, storage: () => area as never });
      },
    }));
    const { net, view, session, wait } = await talk();
    const { fetch } = globalThis;
    let asked = 0;
    vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
      if (path !== "/s") return fetch(path, init);
      asked += 1;
      return Promise.resolve(new Response('<script src="/v/bbbb/js/screen.js"></script>'));
    });
    const reload = vi.fn();
    Object.assign(location, { reload });
    await vi.dynamicImportSettled();
    view(session("open", 1e9));
    await wait(HOURLY);
    expect([asked, reload.mock.calls.length]).toEqual([0, 0]);
    view(session("waiting"));
    await wait(HOURLY);
    expect(asked).toBeGreaterThan(0);
    expect(reload).not.toHaveBeenCalled();
    net.state = "waiting";
    view(session("waiting"));
    await wait(HOURLY);
    expect(reload).toHaveBeenCalledOnce();
  });

  // Break: End waits for the server with the slide up; or an End it did not take is lost, and the slide comes back.
  it.each([
    ["held, on a network that hangs", "hangs", true],
    ["with a server that refuses it", "refuses", false],
  ] as const)("End on the screen takes the slide off at once and for good, %s", async (_, mode, held) => {
    const { net, link, view, session, wait, end, slide } = await talk();
    net.mode = mode;
    if (held) link("offline");
    expect(slide()).toBe(true);
    end();
    await vi.waitFor(() => expect(slide()).toBe(false));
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
  it.each([["hangs", () => new Promise<Response>(() => {}), [{}, { fo: "main" }]]])(
    "FO-01 the file host %s: what the screen's hellos say",
    async (_, answer, said) => {
      const { s } = await page();
      const hellos: object[] = [];
      let pings = 0;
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
        if (path === "https://files.example.test/fo/ping") {
          pings += 1;
          return Promise.race([
            answer(),
            new Promise((_, no) => init.signal?.addEventListener("abort", () => no(new Error("aborted")))),
          ]);
        }
        // One answer for both: a new screen reads the sid and the view, a resume the view's own fields.
        const made = { ...view, sid: "ref.secret", view, fo: "https://files.example.test" };
        return Promise.resolve(Response.json(made, { headers: { "X-Bloop": "1" } }));
      });
      const { createBoot } = await import("../public/js/screen-boot.js");
      const paint = { render() {}, warm() {}, skipEnded() {} };
      // A new tab: an earlier case's screen is not resumed.
      (await import("../public/js/screen-state.js")).store.remove("bloop.sid");
      createBoot({ viewer, launcher, residue: { clear() {}, forget() {} }, paint } as never).start();
      await vi.waitFor(() => expect(hellos).not.toEqual([]));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(hellos).toEqual(said);
      expect(s.link).toBe("ok");
      s.channel?.stop();
      // Break: a PC reloaded before the host answered never asks again, and converted slides do not come.
      createBoot({ viewer, launcher, residue: { clear() {}, forget() {} }, paint } as never).start();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(pings).toBe(said.length);
      s.channel?.stop();
    },
  );

  // Break: a link request with no answer is waited on for good, or not made again: the slide never comes.
  it("a deck's link that gets no answer in 10 s is asked for again at the next command, not before", async () => {
    await page();
    for (const name of ["Element", "HTMLVideoElement"]) vi.stubGlobal(name, ResizeObserver);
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

  // Break: the file on the page cannot be turned from the room, or a clicker's F5 presents it unasked.
  it("turning keys turn the file on the page, presented or not, and a clicker's F5 is the browser's until it is", async () => {
    await page();
    for (const name of ["Element", "HTMLVideoElement", "HTMLButtonElement"]) vi.stubGlobal(name, ResizeObserver);
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {} }));
    const heard: ((e: object) => void)[] = [];
    Object.assign(document, {
      addEventListener: (type: string, run: (e: object) => void) => type === "keydown" && heard.push(run),
    });
    const { createViewer } = await import("../public/js/viewer.js");
    const stage = createViewer({ relink: async () => "failed", bundle: async () => null, onChange() {} });
    const shown = { item: "i1", page: 2, present: false };
    stage.render({ ...live, state: "open", items: [deck(done)], shown, v: 1, approvedAt: 1 } as never);
    await vi.dynamicImportSettled();
    const press = (key: string) => {
      const preventDefault = vi.fn();
      for (const run of heard) run({ key, target: null, preventDefault });
      return preventDefault.mock.calls.length > 0;
    };
    const keys = ["ArrowRight", "ArrowDown", "PageDown", "ArrowLeft", "ArrowUp", "PageUp", " ", "Home", "End"];
    expect([keys.filter(press), stage.shown()?.page]).toEqual([keys, 3]);
    // Left to the browser: not swallowed, and nothing is presented.
    expect([press("F5"), stage.shown()?.present]).toEqual([false, false]);
    stage.render({ ...live, state: "open", items: [deck(done)], shown: { ...shown, present: true }, v: 2 } as never);
    expect(press("F5")).toBe(true);
    expect([keys.filter(press), stage.shown()?.present]).toEqual([keys, true]);
    expect(stage.shown()?.page).toBe(3);
  });

  // Break: picked at the big screen, a link with no player leaves the phone on another file than the screen.
  it("a hand at a live screen picks another file, never what the phone could not follow, and presents none", async () => {
    await page();
    for (const name of ["Element", "HTMLVideoElement"]) vi.stubGlobal(name, ResizeObserver);
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {} }));
    const { createViewer } = await import("../public/js/viewer.js");
    const stage = createViewer({ relink: async () => "failed", bundle: async () => null, onChange() {} });
    const items = [deck(done), link, { ...(deck(done) as object), id: "i3" }];
    const shown = { item: "i1", page: 2, present: false };
    stage.render({ ...live, state: "open", items, shown, v: 1, approvedAt: 1 } as never);
    expect([1, 2].map(stage.picks)).toEqual([false, true]);
    stage.pick(1);
    expect(stage.shown()?.item).toBe("i1");
    stage.pick(2);
    expect(stage.shown()).toMatchObject({ item: "i3", page: 1, present: false });
    await vi.dynamicImportSettled();
  });

  // Break: the list or the card throws on an item of a kind the page does not know, and the slides beside it are gone too.
  it.each(["widget"])("an item of kind %j stands as a card, and the slides beside it turn", async (kind) => {
    await page();
    for (const name of ["Element", "HTMLVideoElement"]) vi.stubGlobal(name, ResizeObserver);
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

  // Break: a photo or video comes first and its `open` frame is lost (blocked sockets, a reload): the viewer leaves the
  // link to the launcher, which never asks, and the Screen waits for good. Or a deck, which has its pages, asks too.
  it.each([
    ["a photo", "image", null, "jpg", ["protocol"]],

    ["a converted deck", "deck", done, "pptx", ["bundle"]],
  ])(
    "%s first, with no `open` frame, asks for its own link once and no other",
    async (_name, show, derived, type, asks) => {
      await page();
      for (const name of ["Element", "HTMLVideoElement"]) vi.stubGlobal(name, ResizeObserver);
      vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {} }));
      vi.stubGlobal("fetch", () => new Promise(() => {}));
      const { createViewer } = await import("../public/js/viewer.js");
      const items = [{ ...(deck(derived, show) as object), type }];
      const view = { ...live, state: "approved", items, shown: null, v: 1, approvedAt: 1 } as never;
      const seen = () => {
        launcher.onView(view);
        stage.render(view);
      };
      const purposes: string[] = [];
      const post = async (_path: string, body: { purpose: string }) => {
        purposes.push(body.purpose);
        // The room pushes its new view before the answer lands.
        seen();
        await new Promise((go) => setTimeout(go, 200));
        if (body.purpose === "bundle") return { ok: false, error: "net" };
        const url = `https://x.test/f/1/A.${type}`;
        return { ok: true, value: { links: { protocol: null, pdf: null, view: url, download: null }, item: 0 } };
      };
      const launcher = createLauncher({
        api: { post },
        sid: () => "ref.secret",
        openWindow: (url: string, item: number, mode: string) => stage.take(url, item, mode as never),
        report: () => true,
        hasGesture: () => true,
        onChange() {},
      } as never);
      const stage = createViewer({ relink: launcher.relink, bundle: launcher.bundle, onChange() {} });
      for (let i = 0; i < 6; i++) {
        seen();
        await vi.advanceTimersByTimeAsync(1000);
      }
      expect(purposes).toEqual(asks);
      await vi.dynamicImportSettled();
    },
  );
});

// Break: the room screen shows a picture whose preview is missing, and the phone says there is none.
it("a picture with no preview is shown from its own file, asked for only as it is drawn", async () => {
  class Picture {
    on: Record<string, () => void> = {};
    src = "";
    style = {};
    setAttribute() {}
    append() {}
    addEventListener(type: string, run: () => void) {
      this.on[type] = run;
    }
    removeAttribute() {
      this.src = "";
    }
  }
  const made: Picture[] = [];
  vi.stubGlobal("document", { createElement: () => made[made.push(new Picture()) - 1], addEventListener() {} });
  vi.stubGlobal("addEventListener", () => {});
  onTestFinished(() => void vi.unstubAllGlobals());
  const { originalPictures } = await import("../public/js/phone/session-item.js");
  const asked: string[] = [];
  const picture = originalPictures(async (id) => {
    asked.push(id);
    return id === "i9" ? null : `/f/${id}`;
  });
  const of = (id: string, ext = "jpg") => ({ id, ext, glyph: ext === "pdf" ? "document" : "image" }) as never;
  const repaint = vi.fn();
  // A browser shows neither as it is.
  expect([picture(of("i0", "heic"), repaint), picture(of("i0", "pdf"), repaint), made]).toEqual([null, null, []]);
  expect([picture(of("i1"), repaint), picture(of("i1"), repaint)]).toEqual(["loading", "loading"]);
  await vi.waitFor(() => expect(made[0]?.src).toBe("/f/i1"));
  // Another comes into view first: the one still loading stops.
  expect(picture(of("i2", "png"), repaint)).toBe("loading");
  expect([made[0]?.src, asked]).toEqual(["", ["i1", "i2"]]);
  await vi.waitFor(() => expect(made[1]?.src).toBe("/f/i2"));
  made[1]?.on.load?.();
  expect([picture(of("i2", "png"), repaint), repaint.mock.calls.length]).toEqual([made[1], 1]);
  // It did not load, or there is no link: none, for today's words.
  picture(of("i3"), repaint);
  made[2]?.on.error?.();
  expect(picture(of("i3"), repaint)).toBe(null);
  picture(of("i9"), repaint);
  await vi.waitFor(() => expect(repaint).toHaveBeenCalledTimes(3));
  expect(picture(of("i9"), repaint)).toBe(null);
});

// Break: the claim had no time limit, so a network that took it and never answered left "Checking the Code" for good.
it("a claim with no answer is said offline after 10 s, and Try Again sends the same key", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.resetModules();
  vi.stubGlobal("location", { search: "", pathname: "/a" });
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("document", { addEventListener() {} });
  const keys: (string | undefined)[] = [];
  const hangs = (_: unknown, init?: RequestInit) => {
    keys.push(new Headers(init?.headers).get("Idempotency-Key") ?? undefined);
    return new Promise<Response>((_, no) => init?.signal?.addEventListener("abort", () => no(new Error("aborted"))));
  };
  const { createApi } = await import("../public/js/core/api.js");
  const kept = JSON.stringify({ code: "ABC234", key: "key-1", at: Date.now() });
  vi.doMock("../public/js/phone/page.js", () => ({
    api: createApi({ fetch: hangs as typeof globalThis.fetch }),
    c: { info: null },
    drop() {},
    pids: { get: () => null },
    store: { get: (name: string) => (name === "bloop.resume" ? kept : null), set() {}, remove() {} },
  }));
  onTestFinished(() => {
    vi.doUnmock("../public/js/phone/page.js");
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const { createClaim } = await import("../public/js/phone/claim.js");
  const said: string[] = [];
  let again = () => {};
  const fail = (code: string, retry?: (() => void) | null) => {
    said.push(code);
    again = retry ?? again;
  };
  const parts = { list: { listOwn() {} }, files: { stop() {} }, link() {} };
  void createClaim({ render() {}, fail, setView() {} }, parts).begin();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(said).toEqual(["offline"]);
  again();
  await vi.advanceTimersByTimeAsync(0);
  expect(keys).toEqual(["key-1", "key-1"]);
});

// Break: a PDF taken out of the session stays on the wall in its window, or the photo after it never gets a link.
it("the window of the file that led closes once it is out, and a link goes to its file wherever that stands", () => {
  const close = vi.fn();
  const openWindow = vi.fn((): object | boolean => ({ close }));
  const launcher = createLauncher({ openWindow, report: () => true, onChange() {} } as never);
  const see = (...ids: string[]) =>
    launcher.onView({ ...live, state: "open", items: ids.map((id) => ({ kind: "link", id })), approvedAt: 1 } as never);
  see("i1", "i2");
  const open = (url: string, item: number, id: string) =>
    launcher.launch({ protocol: null, pdf: url, view: null, download: null }, item, id);
  open("/f/1/A.pdf", 0, "i1");
  // The page shows the next one itself, with no window.
  openWindow.mockReturnValueOnce(true);
  open("/f/3/C.jpg", 1, "i2");
  see("i1", "i2", "i3");
  expect(close).not.toHaveBeenCalled();
  see("i2", "i3");
  expect(close).toHaveBeenCalledOnce();
  open("/f/2/B.pdf", 1, "i2");
  open("/f/1/A2.pdf", 0, "i1");
  expect(openWindow.mock.calls.slice(2)).toEqual([["/f/2/B.pdf", 0, "pdf"]]);
});

describe("Session Ended names every file left in Downloads", () => {
  it.each([["two, one of them fetched twice", ["A.pptx", "B.pdf", "A.pptx"], "A.pptx and B.pdf"]])(
    "%s",
    (_name, files, names) => {
      const launcher = createLauncher({ startDownload() {}, onChange() {} } as never);
      for (const [i, file] of files.entries())
        launcher.launch({ protocol: null, pdf: null, view: null, download: `/f/${i}/${file}` });
      expect(endLine(null, launcher.left())).toBe(`Delete ${names} from Downloads before you leave`);
      launcher.reset();
      expect(endLine(null, launcher.left())).toBe("");
    },
  );
});
