// The client's data owners read through their public modules: the one fetch wrapper, the size and clock labels, the
// controls' placement, the refusal words and the format-table readers. Project `node`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi } from "../public/js/core/api.js";
import { openChannel } from "../public/js/core/channel.js";
import { didntLoad } from "../public/js/core/did-not-load.js";
import { itemLine } from "../public/js/core/format.js";
import { placeControls } from "../public/js/core/placement.js";
import { codeToast, refusalToast } from "../public/js/core/refusal.js";
import { linkAddress } from "../public/js/library/columns.js";
import { clockLabel } from "../public/js/shared/date.js";
import { cleanLink, playerOf } from "../public/js/shared/links.js";
import { isPrefs } from "../public/js/shared/prefs.js";
import { sizeLabel } from "../public/js/shared/units.js";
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

  it("a 304 answers a conditional read as nothing changed", async () => {
    const res = await apiFor(() => reply(304, null)).call("GET", "/api/x", { headers: { "If-None-Match": '"a"' } });
    expect(res).toMatchObject({ ok: true, status: 304, value: null });
  });

  it("a refusal keeps the server's own code and body, for a page whose codes are not the table's", async () => {
    const res = await apiFor(() => reply(409, '{"code":"folder_full","n":3}', ours)).get("/api/x");
    expect(res).toMatchObject({ ok: false, error: "bad_request", status: 409, code: "folder_full", body: { n: 3 } });
  });

  it("a file-origin read takes bytes with no marker, and a refusal there is still a refusal", async () => {
    const sent: RequestInit[] = [];
    const api = createApi({
      fetch: (async (_url: string, init: RequestInit) => {
        sent.push(init);
        return reply(206, "abc");
      }) as unknown as typeof fetch,
    });
    const res = await api.call("GET", "https://files.example.test/b/t/s/480.pack", {
      file: true,
      as: "blob",
      headers: { Range: "bytes=0-2" },
    });
    expect(res.ok && (await (res.value as Blob).text())).toBe("abc");
    expect(sent[0]).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
    const gone = apiFor(() => reply(503, "")).call("GET", "https://files.example.test/x", { file: true, as: "blob" });
    expect(await gone).toMatchObject({ ok: false, error: "service_down", status: 503 });
  });

  it("no answer at all is offline", async () => {
    const api = createApi({
      fetch: (async () => {
        throw new TypeError("Failed to fetch");
      }) as typeof fetch,
    });
    expect(await api.get("/api/x")).toEqual({ ok: false, error: "offline" });
  });
});

it.each([
  [1, "1 KB"],
  [340 * 1024, "340 KB"],
  [2 * 1024 * 1024, "2 MB"],
  [3.4 * 1024 * 1024, "3.4 MB"],
  [18 * 1024 * 1024, "18 MB"],
  [1.2 * 1024 ** 3, "1.2 GB"],
])("a size of %d bytes reads %s", (bytes, label) => {
  expect(sizeLabel(bytes)).toBe(label);
});

it("a clock reads 24 hours with a leading zero", () => {
  expect(clockLabel(Date.UTC(2026, 11, 6, 9, 5), "UTC")).toBe("09:05");
  expect(clockLabel(Date.UTC(2026, 11, 6, 0, 30), "UTC")).toBe("00:30");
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

// Break: the network goes before the polling part was ever loaded, so it cannot load: the page never hears that it is
// offline, and never polls again either.
it("a page whose polling part cannot load is offline, and polls once it can", async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubGlobal("document", { hidden: false });
  let away = true;
  vi.doMock("../public/js/core/poll.js", () => {
    if (away) throw new TypeError("Failed to fetch dynamically imported module");
    return { createPoller: (h: { onLink: (link: string) => void }) => ({ start: () => h.onLink("ok"), stop() {} }) };
  });
  const { openChannel: open } = await import("../public/js/core/channel.js");
  const links: string[] = [];
  const channel = open({
    url: "wss://bloop.test/ws",
    connect: () => {
      const ws = { send() {}, close() {}, onclose() {} };
      queueMicrotask(() => ws.onclose());
      return ws;
    },
    onLink: (link: string) => links.push(link),
  } as never);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(new Set(links)).toEqual(new Set(["offline"]));
  away = false;
  vi.doUnmock("../public/js/core/poll.js");
  vi.doMock("../public/js/core/poll.js", () => ({
    createPoller: (h: { onLink: (link: string) => void }) => ({ start: () => h.onLink("ok"), stop() {} }),
  }));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(links.at(-1)).toBe("ok");
  channel.stop();
  vi.doUnmock("../public/js/core/poll.js");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the controls' placement", () => {
  const stage = { w: 1000, h: 600 };
  const need = { pill: 60, stackW: 80, stackH: 200, inset: 16, rail: false };
  it.each([
    ["under the item when the slack below holds the pill", { w: 800, h: 400 }, need, "under"],
    ["at the right when only the sides have room", { w: 700, h: 590 }, need, "right"],
    ["on the rail when neither has room and the rail does", { w: 990, h: 590 }, { ...need, rail: true }, "rail"],
    ["over the item's foot otherwise", { w: 990, h: 590 }, need, "float"],
  ])("%s", (_name, item, needs, place) => {
    expect(placeControls(item, stage, needs)).toBe(place);
  });
});

describe("what a refused file says", () => {
  it("names the macro-free twin of a macro file", () => {
    expect(codeToast("Talk.pptm", "macro_content", undefined)).toEqual({
      title: "Not Added",
      body: "Talk.pptm",
      named: true,
      label: "Talk.pptm can't be added. It has macros, save a copy without them as .pptx",
    });
  });

  it("gives the library's cap when the API names one, and none when it does not", () => {
    expect(codeToast("a.pdf", "too_large", 100).label).toBe("a.pdf can't be added. File Too Large. Up to 100 MB");
    expect(codeToast("a.pdf", "too_large", undefined).label).toBe(
      "a.pdf can't be added. File Too Large. Over the size limit",
    );
  });

  it("one refused file shows its name as the line, under the reason as the title", () => {
    expect(codeToast("Budget.xyz", "bad_type", undefined)).toMatchObject({
      title: "Unsupported File Type",
      body: "Budget.xyz",
      named: true,
    });
  });

  it("an unknown code reads as the plain Not Added", () => {
    expect(codeToast("a.pdf", "constructor", undefined)).toEqual({
      title: "Not Added",
      body: "a.pdf",
      named: true,
      label: "a.pdf can't be added. Try again in a moment",
    });
  });

  it("the phone's pre-send video refusal says the recording time", () => {
    expect(refusalToast("large", { maxMB: 300, video: true })).toMatchObject({
      title: "Video Too Long",
      body: "Up to about 5 minutes (300 MB)",
    });
  });

  it.each([
    ["online (its build was replaced) is a toast naming it, with Reload", true, ""],
    ["offline says to check the connection, with Reload too", false, "Check your connection, then try again"],
  ])("a part that failed to load %s", (_what, onLine, body) => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    vi.stubGlobal("navigator", { onLine });
    const toast = didntLoad("Length");
    expect(toast).toMatchObject({ title: "Length Didn't Load", tone: "error", body, action: { label: "Reload" } });
    toast.action.run();
    expect(reload).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});

describe("the link and preference owners the file manager reads", () => {
  it.each([
    [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=abc&t=43&list=PL1&feature=share",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=43&list=PL1",
    ],
    ["https://example.com/a?utm_source=x&fbclid=y&id=7#top", "https://example.com/a?id=7#top"],
    ["https://x.com/user/status/1?s=20&t=abc", "https://x.com/user/status/1"],
    ["https://example.com/a?s=2&t=3&ref=4", "https://example.com/a?s=2&t=3&ref=4"],
    [
      "https://www.amazon.co.uk/Some-Title-Here/dp/B08N5WRWNW/ref=sr_1_3?qid=1&th=1&psc=1",
      "https://www.amazon.co.uk/dp/B08N5WRWNW?th=1&psc=1",
    ],
    [
      "https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fwww.bbc.co.uk%2Fnews%3Futm_medium%3Dx&data=05",
      "https://www.bbc.co.uk/news",
    ],
    ["https://www.google.com/url?q=https://example.org/p&sa=D", "https://example.org/p"],
    ["https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.org%2Fp%3Ffbclid%3D1", "https://example.org/p"],
    ["https://www.google.com/url?q=javascript:alert(1)", "https://www.google.com/url?q=javascript:alert(1)"],
    ["saputra.co.uk", "https://saputra.co.uk/"],
    ["https://us02web.zoom.us/j/123?pwd=SECRET&utm_campaign=a", "https://us02web.zoom.us/j/123?pwd=SECRET"],
  ])("a pasted link %s is stored as %s", (pasted, stored) => {
    expect(cleanLink(pasted)).toBe(stored);
  });

  it.each([
    ["javascript:alert(1)"],
    ["data:text/html,hi"],
    ["ftp://example.com/file"],
    ["https://someone@example.com/"],
    ["https://localhost/"],
    ["not a link"],
    [""],
  ])("LINK-01 %j is no link", (pasted) => {
    expect(cleanLink(pasted)).toBeNull();
  });

  it.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "www.youtube.com/watch?v=dQw4w9WgXcQ"],
    ["https://en.wikipedia.org/wiki/Comparative_advantage#History", "en.wikipedia.org/wiki/Comparative_advantage"],
    ["https://us02web.zoom.us/j/123?pwd=SECRET", "us02web.zoom.us/j/123"],
    ["https://x.sharepoint.com/f?e=ABC&id=5&token=T", "x.sharepoint.com/f?id=5"],
    ["https://example.com/a%20b/", "example.com/a b"],
    ["https://example.com/%E0%A4%A", "example.com/%E0%A4%A"],
  ])("a stored link %s is shown as %s, secrets out", (stored, shown) => {
    expect(linkAddress(stored)).toBe(shown);
  });

  it.each([
    [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=9",
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0",
    ],
    ["https://youtu.be/dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0"],
    ["https://m.youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0"],
    ["https://vimeo.com/76979871", "https://player.vimeo.com/video/76979871?autoplay=1&dnt=1"],
    ["https://www.loom.com/share/abc123DEF?sid=x", "https://www.loom.com/embed/abc123DEF?autoplay=1"],
    ["https://www.ted.com/talks/some_talk-2020", "https://embed.ted.com/talks/some_talk-2020"],
  ])("LINK-05 %s plays in %s", (stored, player) => {
    expect(playerOf(stored)).toBe(player);
  });

  it.each([
    ["http://vimeo.com/76979871"],
    ["https://evilvimeo.com/76979871"],
    ["https://vimeo.com.evil.example/76979871"],
    ["https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ"],
    ["https://notyoutu.be/dQw4w9WgXcQ"],
    ["https://www.youtube.com/watch?v=short"],
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ%22%3E%3Cscript%3E"],
    ["https://vimeo.com/channels/staffpicks"],
    ["javascript:alert(1)"],
    ["data:text/html,<p>x</p>"],
    ["not a link"],
  ])("LINK-05 %s has no player", (stored) => {
    expect(playerOf(stored)).toBeNull();
  });

  it.each([
    [{}, true],
    [
      {
        sort: { key: "name", dir: 1 },
        trashSort: { key: "days", dir: -1 },
        cols: ["mod", "size"],
        types: ["links"],
        pins: ["a1"],
      },
      true,
    ],
    [{ sort: { key: "days", dir: 1 } }, false],
    [{ trashSort: { key: "mod", dir: 1 } }, false],
    [{ sort: { key: "name", dir: 2 } }, false],
    [{ sort: { key: "name", dir: 1, extra: 1 } }, false],
    [{ cols: ["mod", "mod"] }, false],
    [{ cols: ["used"] }, false],
    [{ types: ["Documents"] }, false],
    [{ pins: [""] }, false],
    [{ pins: ["x".repeat(65)] }, false],
    [{ pins: [1] }, false],
    [{ theme: "dark" }, false],
    [{ constructor: 1 }, false],
    [["sort"], false],
    [null, false],
    ["{}", false],
  ])("LIB-17 prefs %j pass: %s", (raw, pass) => {
    expect(isPrefs(raw)).toBe(pass);
  });

  it("LIB-17 a hundred pins pass and no more", () => {
    const pins = (n: number) => ({
      pins: Array.from({ length: n }, (_, i) => `p${i}`),
    });
    expect([isPrefs(pins(100)), isPrefs(pins(101))]).toEqual([true, false]);
  });
});

// LINK-05 (seam: library): the frames a video link plays in. Only /library may frame the four players, by their exact
// addresses; no other page frames anything of the sort.
const FILES = "https://files.example.test";
const FRAMES =
  "frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://www.loom.com/embed/ https://embed.ted.com";
const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `));

describe("LINK-05 the players /library frames", () => {
  it("names exactly the four players, with no wildcard and no scheme-only source", () => {
    const csp = pageCsp("/library", FILES) ?? "";
    expect(directive(csp, "frame-src")).toBe(FRAMES);
    expect(directive(csp, "frame-src")).not.toMatch(/\*|\shttps?:(\s|$)|'self'|data:|blob:/);
  });

  it("lets only those four origins go fullscreen in a /library frame, autoplay stays off", () => {
    const feature = (name: string) =>
      headersFor("library")
        ["Permissions-Policy"]?.split(", ")
        .find((f) => f.startsWith(`${name}=`));
    expect(feature("fullscreen")).toBe(
      'fullscreen=(self "https://www.youtube-nocookie.com" "https://player.vimeo.com" "https://www.loom.com" "https://embed.ted.com")',
    );
    expect(feature("autoplay")).toBe("autoplay=()");
    expect(feature("screen-wake-lock")).toBe("screen-wake-lock=(self)");
  });

  it("does not let any other page frame them, and the old /files address has no policy", () => {
    expect(pageCsp("/s", FILES)).not.toMatch(/youtube|vimeo|loom|ted\.com/);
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
