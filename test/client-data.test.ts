// The client's data owners read through their public modules: the one fetch wrapper, the size and clock labels, the
// controls' placement, the refusal words and the format-table readers. Project `node`.
import { describe, expect, it, vi } from "vitest";
import { createApi } from "../public/js/core/api.js";
import { placeControls } from "../public/js/core/placement.js";
import { codeToast, didntLoad, refusalToast } from "../public/js/core/refusal.js";
import { linkAddress } from "../public/js/library/columns.js";
import { glyphOf, kindWord, pagedTile, type Row } from "../public/js/library/model.js";
import { clockLabel } from "../public/js/shared/date.js";
import { cleanLink, playerOf } from "../public/js/shared/links.js";
import { isPrefs } from "../public/js/shared/prefs.js";
import { sizeLabel } from "../public/js/shared/units.js";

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
      title: "Talk.pptm Can't Be Added",
      body: "This file has macros. Save a copy without them as .pptx.",
    });
  });

  it("gives the library's cap when the API names one, and none when it does not", () => {
    expect(codeToast("a.pdf", "too_large", 100).body).toBe("bloop takes files up to 100 MB.");
    expect(codeToast("a.pdf", "too_large", undefined).body).toBe("This file is over bloop's size limit.");
  });

  it("an unknown code reads as the plain Can't Be Added", () => {
    expect(codeToast("a.pdf", "constructor", undefined)).toEqual({
      title: "a.pdf Can't Be Added",
      body: "Try again in a moment.",
    });
  });

  it("the phone's pre-send video refusal says the recording time", () => {
    expect(refusalToast("large", { demo: false, maxMB: 300, video: true })).toMatchObject({
      title: "Video Too Long",
      body: "bloop takes videos up to about 5 minutes (300 MB). Trim it and try again.",
    });
  });

  it("a part that failed to load online (its build was replaced) is a toast naming it, with Reload", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    vi.stubGlobal("navigator", { onLine: true });
    const toast = didntLoad("Length");
    expect(toast).toMatchObject({
      title: "Length Didn't Load",
      body: "Reload to try again.",
      error: true,
      action: { label: "Reload" },
    });
    toast.action?.run();
    expect(reload).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("a part that failed to load offline says to check the connection, with no action", () => {
    vi.stubGlobal("navigator", { onLine: false });
    expect(didntLoad("Length")).toEqual({
      title: "Length Didn't Load",
      body: "Check your connection, then try again.",
      error: true,
    });
    vi.unstubAllGlobals();
  });
});

describe("a row's kind, read from the format table", () => {
  it.each([
    ["pptx", "PowerPoint", "deck"],
    ["docx", "Word document", "document"],
    ["csv", "CSV spreadsheet", "sheet"],
    ["PNG", "PNG image", "image"],
    ["webm", "WebM video", "video"],
    ["nope", "File", "document"],
  ])("%s is %s with the %s glyph", (ext, word, glyph) => {
    expect([kindWord(ext), glyphOf({ ext } as Row)]).toEqual([word, glyph]);
  });

  it.each([
    ["pptx", true],
    ["pdf", true],
    ["docx", true],
    ["txt", false],
    ["md", false],
    ["xlsx", false],
    ["jpg", false],
  ])("%s tile is contained: %s", (ext, paged) => {
    expect(pagedTile(ext)).toBe(paged);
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
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "youtube.com/watch?v=dQw4w9WgXcQ"],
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
