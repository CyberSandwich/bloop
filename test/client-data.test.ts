// The client's data owners read through their public modules: the fetch wrapper's block page, the socket channel's
// reconnects, the video players and who may frame them, and a link's host. Project `node`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi } from "../public/js/core/api.js";
import { openChannel } from "../public/js/core/channel.js";
import { pagesOf } from "../public/js/core/demo.js";
import { itemLine } from "../public/js/core/format.js";
import { linkAddress } from "../public/js/library/columns.js";
import { playerOf } from "../public/js/shared/links.js";
import { DEMO_ITEMS } from "../src/shared/demo-catalog.ts";
import { headersFor, pageCsp } from "../src/worker/headers.ts";

const reply = (status: number, body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers });
const ours = { "X-Bloop": "1" };
const apiFor = (answer: () => Response) => createApi({ fetch: (async () => answer()) as typeof fetch });

describe("the one fetch wrapper", () => {
  it("REL-03 a 200 without bloop's marker, or one that is not JSON, is the network's block page", async () => {
    expect(await apiFor(() => reply(200, "{}")).get("/api/x")).toEqual({ ok: false, error: "network_blocked" });
    expect(await apiFor(() => reply(200, "<html>", ours)).get("/api/x")).toEqual({
      ok: false,
      error: "network_blocked",
    });
  });
});

// The server answers a hello it did not get within 5 s with the same `unauthorized` as a wrong one (do/sockets.ts).
describe("a hello the server refused", () => {
  /** A channel whose first socket is refused, and what the page then hears; `read` answers the state over HTTP. */
  const refused = (read: object) => {
    vi.stubGlobal("document", { hidden: false });
    const heard = { sockets: 0, views: [] as unknown[], errors: [] as string[] };
    let first: object | null = null;
    const channel = openChannel({
      url: "wss://bloop.test/ws",
      statePath: "/api/pair/state",
      credential: "ref.secret",
      helloKey: "pid",
      api: { get: async () => read },
      connect: () => {
        heard.sockets += 1;
        const ws = { send() {}, close() {} };
        first ??= ws;
        return ws;
      },
      onView: (view: unknown) => heard.views.push(view),
      onError: (code: string) => heard.errors.push(code),
      onLink() {},
    } as never);
    (first as unknown as { onmessage: (e: { data: string }) => void }).onmessage({
      data: JSON.stringify({ v: 1, t: "error", code: "unauthorized" }),
    });
    return { heard, channel };
  };
  afterEach(() => vi.unstubAllGlobals());

  it("late, over a session that runs: the page keeps it, reads it, and connects again", async () => {
    const { heard, channel } = refused({ ok: true, value: { state: "open" } });
    await vi.waitFor(() => expect(heard.sockets).toBe(2), 3000);
    expect(heard.views).toContainEqual({ state: "open" });
    expect(heard.errors).toEqual([]);
    channel.stop();
  });

  it("over a dead credential: the read says so, once, and nothing connects again", async () => {
    const { heard } = refused({ ok: false, error: "pairing_invalid" });
    await vi.waitFor(() => expect(heard.errors).toEqual(["pairing_invalid"]), 3000);
    await new Promise((done) => setTimeout(done, 1200));
    expect(heard).toEqual({ sockets: 1, views: [], errors: ["pairing_invalid"] });
  });

  // Break: each refusal counted as a connection, so the wait never grew and the page opened a socket a second.
  it("every time, with the read failing too: the page waits longer before each new socket", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", { hidden: false });
    let sockets = 0;
    const channel = openChannel({
      url: "wss://bloop.test/ws",
      statePath: "/api/pair/state",
      credential: "ref.secret",
      helloKey: "pid",
      api: { get: async () => ({ ok: false, error: "offline" }) },
      connect: () => {
        sockets += 1;
        const ws = { send() {}, close() {}, onmessage: (_e: { data: string }) => {} };
        queueMicrotask(() => ws.onmessage({ data: JSON.stringify({ v: 1, t: "error", code: "unauthorized" }) }));
        return ws;
      },
      onView() {},
      onError() {},
      onLink() {},
    } as never);
    await vi.advanceTimersByTimeAsync(60_000);
    channel.stop();
    vi.useRealTimers();
    expect(sockets).toBeGreaterThan(2);
    expect(sockets).toBeLessThan(15);
  });
});

// Break: a hall whose phones lose their sockets in one moment comes back in one second.
it("phones that lose their socket together come back spread over the page's own time", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { hidden: false });
  const start = Date.now();
  const back: number[] = [];
  const channels = Array.from({ length: 200 }, () => {
    let sockets = 0;
    return openChannel({
      url: "wss://bloop.test/ws",
      spread: 5000,
      api: { get: async () => ({ ok: false, error: "offline" }) },
      connect: () => {
        sockets += 1;
        const ws = { send() {}, close() {}, onclose() {} };
        if (sockets === 1) queueMicrotask(() => ws.onclose());
        else if (sockets === 2) back.push(Date.now() - start);
        return ws;
      },
      onLink() {},
    } as never);
  });
  await vi.advanceTimersByTimeAsync(5000);
  for (const c of channels) c.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  const inEach = [0, 1, 2, 3, 4].map((s) => back.filter((ms) => Math.floor(ms / 1000) === s).length);
  expect(back).toHaveLength(200);
  expect(Math.min(...inEach)).toBeGreaterThan(15);
});

// Break: a full room's phones push each other out, over and over.
it("a page whose socket gave way in a full room polls at once, and tries the socket again only after half a minute", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { hidden: false });
  let sockets = 0;
  let reads = 0;
  const channel = openChannel({
    url: "wss://bloop.test/ws",
    spread: 5000,
    api: {
      get: async () => {
        reads += 1;
        return { ok: true, value: {} };
      },
    },
    connect: () => {
      sockets += 1;
      const ws = { send() {}, close() {}, onclose(_e: { code: number }) {} };
      if (sockets === 1) queueMicrotask(() => ws.onclose({ code: 4013 }));
      return ws;
    },
    onView() {},
    onLink() {},
  } as never);
  await vi.advanceTimersByTimeAsync(29_000);
  expect([sockets, reads > 0]).toEqual([1, true]);
  await vi.advanceTimersByTimeAsync(31_000);
  expect(sockets).toBeGreaterThan(1);
  channel.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Break: a visitor's own deck is shown as the demo's five slides, or asked for at an address that is no page's.
it("in a demo its own deck has the site's slides, and one that was added its own pages, once it has any", () => {
  const demo = { mode: "demo", kind: "owner" } as const;
  const deck = (name: string, pages = 0) =>
    ({ kind: "file", name, type: "pptx", derived: pages ? { slides: true, pages } : null }) as never;
  expect(pagesOf(deck(DEMO_ITEMS.deck.name), demo)?.[0]).toMatch(/^\/img\//);
  expect(pagesOf(deck("Talk.pptx"), demo)).toBeNull();
  for (const name of ["Talk.pptx", DEMO_ITEMS.deck.name])
    expect(pagesOf(deck(name, 2), demo), name).toEqual(["s/1", "s/2"]);
});

describe("the players a link may play in", () => {
  it.each([
    ["https://evilvimeo.com/76979871"],
    ["https://vimeo.com.evil.example/76979871"],
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ%22%3E%3Cscript%3E"],
  ])("LINK-05 %s has no player", (stored) => {
    expect(playerOf(stored)).toBeNull();
  });
});

// LINK-05 (seams: library, pairing): the frames a video link plays in. /library, /s and /a may frame the four players, by
// their exact addresses; no other page frames anything of the sort.
const FILES = "https://files.example.test";
const FRAMES =
  "frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://www.loom.com/embed/ https://embed.ted.com";
const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `));

describe("LINK-05 the players /library frames", () => {
  it("names exactly the four players on /library, /s and /a, with no wildcard, and hands each page only its own features", () => {
    const library = pageCsp("/library", FILES) ?? "";
    expect(directive(library, "frame-src")).toBe(`${FRAMES} ${FILES}/x/`);
    expect(directive(library, "frame-src")).not.toMatch(/\*|\shttps?:(\s|$)|'self'|data:|blob:/);

    // Only those four origins go fullscreen in a /library frame, and autoplay stays off.
    const feature = (name: string) =>
      headersFor("library")
        ["Permissions-Policy"]?.split(", ")
        .find((f) => f.startsWith(`${name}=`));
    expect(feature("fullscreen")).toBe(
      'fullscreen=(self "https://www.youtube-nocookie.com" "https://player.vimeo.com" "https://www.loom.com" "https://embed.ted.com")',
    );
    expect(feature("autoplay")).toBe("autoplay=()");
    expect(feature("screen-wake-lock")).toBe("screen-wake-lock=(self)");

    // Break: the room's screen frames or starts a site nobody approved as a player, or hands a player more than sound.
    expect(directive(pageCsp("/s", FILES) ?? "", "frame-src")).toBe(`${FRAMES} ${FILES}/x/`);
    const screen = headersFor("screen")["Permissions-Policy"]?.split(", ") ?? [];
    expect(screen.filter((f) => !f.endsWith("=()"))).toEqual([
      'autoplay=(self "https://www.youtube-nocookie.com" "https://player.vimeo.com" "https://www.loom.com" "https://embed.ted.com")',
      "fullscreen=(self)",
      "screen-wake-lock=(self)",
    ]);

    // Break: the phone's page frames or starts another site; or a driven session's text, photo and film do not load.
    const phone = pageCsp("/a", FILES) ?? "";
    expect(directive(phone, "frame-src")).toBe(FRAMES);
    for (const name of ["img-src", "media-src", "connect-src"])
      expect(directive(phone, name)).toBe(`${name} 'self' ${FILES}`);
    const session = headersFor("session")["Permissions-Policy"]?.split(", ") ?? [];
    expect(session.filter((f) => !f.endsWith("=()"))).toEqual([
      'autoplay=(self "https://www.youtube-nocookie.com" "https://player.vimeo.com" "https://www.loom.com" "https://embed.ted.com")',
      "camera=(self)",
      "screen-wake-lock=(self)",
    ]);
  });

  it("does not let any other page frame them, and the old /files address has no policy", () => {
    for (const policy of ["landing", "app", "auth", "preview", "report"] as const) {
      const { "Content-Security-Policy": csp, "Permissions-Policy": may } = headersFor(policy);
      expect(`${csp} ${may}`, policy).not.toMatch(/youtube|vimeo|loom|ted\.com|autoplay=\(self/);
    }
    expect(pageCsp("/files", FILES)).toBeNull();
  });
});

describe("a link's host", () => {
  it("LINK-01 the chooser's row and a session's row name the real host, look-alike letters spelled out", () => {
    // The first letter is Cyrillic.
    const url = "https://\u0430pple.com/talk";
    expect(linkAddress(url)).toBe("xn--pple-43d.com/talk");
    expect(itemLine({ kind: "link", id: "i1", url, title: "apple.com" })).toBe("Link · xn--pple-43d.com");
    // "www." is part of the name: www.github.io and github.io can be two people's.
    expect(itemLine({ kind: "link", id: "i1", url: "https://www.github.io/", title: "G" })).toBe(
      "Link · www.github.io",
    );
  });
});
