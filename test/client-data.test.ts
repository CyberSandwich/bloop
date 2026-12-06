// The client's data owners read through their public modules: the one fetch wrapper, the size and clock labels, the
// controls' placement, the refusal words and the format-table readers. Project `node`.
import { describe, expect, it } from "vitest";
import { createApi } from "../public/js/core/api.js";
import { placeControls } from "../public/js/core/placement.js";
import { codeToast, didntLoad, refusalToast } from "../public/js/core/refusal.js";
import { glyphOf, kindWord, pagedTile, type Row } from "../public/js/library/model.js";
import { clockLabel } from "../public/js/shared/date.js";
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

  it("a HEAD on the file origin goes without a body, and a blob read reports its bytes as they land", async () => {
    const sent: RequestInit[] = [];
    const api = createApi({
      fetch: (async (_url: string, init: RequestInit) => {
        sent.push(init);
        return init.method === "HEAD" ? reply(200, null) : reply(200, "abcd", { "Content-Length": "4" });
      }) as unknown as typeof fetch,
    });
    expect(await api.call("HEAD", "https://files.example.test/f", { file: true })).toMatchObject({ ok: true });
    expect(sent[0]).toMatchObject({ method: "HEAD", credentials: "omit" });
    expect(sent[0]?.body).toBeUndefined();
    const fractions: (number | null)[] = [];
    const res = await api.call("GET", "https://files.example.test/p.jpg", {
      file: true,
      as: "blob",
      onProgress: (f) => fractions.push(f),
    });
    expect(res.ok && (await (res.value as Blob).text())).toBe("abcd");
    expect(fractions.at(0)).toBe(0);
    expect(fractions.at(-1)).toBe(1);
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

  it("a part that failed to load is a toast naming it", () => {
    expect(didntLoad("Length")).toEqual({
      title: "Length Didn't Load",
      body: "Check your connection, then try again.",
      error: true,
    });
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
