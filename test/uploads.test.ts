// What may come in and what it costs: the hostile file table, the guest drop, the library multipart pipeline, quota
// races, the converter's output checks and the GUEST_DROP off switch. Runs in `worker` and, for the off switch, `strict`.
import { runDurableObjectAlarm } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stripLocation } from "../public/js/core/video.js";
import { cleanName, isValidName } from "../public/js/shared/file-name.js";
import { dbOf } from "../src/worker/auth/db.ts";
import { parseConfig } from "../src/worker/config.ts";
import { convertDepsFor } from "../src/worker/convert/deps.ts";
import { bundleAllowlist, outputKey } from "../src/worker/convert/keys.ts";
import {
  checkManifest,
  collect,
  parsePath,
  pieceGuard,
  sha256Hex,
  storedPaths,
} from "../src/worker/convert/outputs.ts";
import { realPort } from "../src/worker/convert/port.ts";
import { PROFILES } from "../src/worker/convert/profile.ts";
import { readRun } from "../src/worker/convert/results.ts";
import { startConversion } from "../src/worker/convert/start.ts";
import { buildStubOutputs } from "../src/worker/convert/stub-outputs.ts";
import { crc32 } from "../src/worker/crc32.ts";
import { GraphFileSource } from "../src/worker/seams/file-source/graph.ts";
import type { RangeReader } from "../src/worker/seams/guest-drop/index.ts";
import { scanPdf, scanPdfChunks } from "../src/worker/seams/guest-drop/pdf-scan.ts";
import { validate } from "../src/worker/seams/guest-drop/validate.ts";
import { converterStub } from "../src/worker/stubs.ts";
import { uploadDepsFor } from "../src/worker/uploads/deps.ts";
import {
  abortLibrary,
  completeLibrary,
  createLibrary,
  type Deps,
  type Presigner,
  putPart,
  urlsFor,
} from "../src/worker/uploads/pipeline.ts";
import * as store from "../src/worker/uploads/store.ts";
import { sweepUploads } from "../src/worker/uploads/sweep.ts";
import { buildCfb } from "./cfb-builder.ts";
import children from "./fixtures/graph/children.json";
import pptmItem from "./fixtures/graph/item-pptm.json";
import { api, claim, cookie, d1, fetchLink, member, ORIGIN, pair, putDrop, screen, screenSocket } from "./harness.ts";
import { CLEAN, HOSTILE } from "./pdf-corpus.ts";
import {
  buildZip,
  concat,
  reader,
  validDeck,
  validGif,
  validHeic,
  validJpeg,
  validPdf,
  validPng,
  validVideo,
  validWebp,
} from "./zip-builder.ts";

const OFF = env.GUEST_DROP === "off";
const guestOn = describe.skipIf(OFF);
const enc = new TextEncoder();
const MIB = 1024 * 1024;
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

afterEach(() => {
  vi.useRealTimers();
});

const check = (bytes: Uint8Array, declared: Parameters<typeof validate>[1]) => validate(reader(bytes), declared);
const refused = (error: string) => ({ ok: false, error });
const problem = async (res: Response) => {
  const body = (await res.json()) as { code: string };
  return [res.status, body.code];
};

/** A live screen and a phone that claimed it as a guest, with the screen's socket. */
async function guest() {
  const scr = await screen("live");
  const sock = await screenSocket(scr.sid);
  const { pid } = await pair(scr.code, "guest");
  return { scr, sock, pid };
}
/** The one guest object count; a refusal must leave it unchanged. */
const objects = async () => (await env.GUEST_FILES.list({ prefix: "g/" })).objects.length;
const lastRow = async () => (await d1("SELECT * FROM guest_file ORDER BY created_at DESC, rowid DESC LIMIT 1"))[0];
/** The drop, the screen's Open click and the first `open` frame. */
async function opened(bytes: Uint8Array, name: string) {
  const g = await guest();
  const res = await putDrop(g.pid, bytes, { name });
  expect(res.status, await res.clone().text()).toBe(200);
  await res.text();
  g.sock.send({ t: "open.click" });
  const open = await g.sock.waitFor((f) => f.t === "open");
  return { ...g, links: open.links as { protocol: string | null; pdf: string | null; view: string | null } };
}

// The verdict table: [row, claim, bytes, declared type, expected error or "ok"].
const OK = "ok";
const pdfBody = (body: string) => enc.encode(`%PDF-1.5\n${body}\n%%EOF\n`);
const png = validPng();
const bomb = (over: object) => validDeck([{ name: "ppt/media/a.xml", data: "x", method: 8, ...over }]);
const rels = (type: string, extra = ' TargetMode="External"') =>
  `<Relationships><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="https://example.com/a"${extra}/></Relationships>`;
const withRels = (xml: string) => validDeck([{ name: "ppt/_rels/presentation.xml.rels", data: xml, method: 8 }]);
type Row = [
  row: string,
  label: string,
  bytes: () => Uint8Array,
  declared: Parameters<typeof validate>[1],
  expected: string,
];
const heic = () => concat([new Uint8Array([0, 0, 0, 0x18]), enc.encode("ftypheic"), new Uint8Array(64)]);
const zip64 = () => {
  const z = validDeck();
  const locator = new Uint8Array([0x50, 0x4b, 0x06, 0x07, ...new Array(16).fill(0)]);
  return concat([z.slice(0, z.length - 22), locator, z.slice(z.length - 22)]);
};
const entries = (n: number) =>
  validDeck(Array.from({ length: n }, (_, i) => ({ name: `ppt/slides/s${i}.xml`, data: "" })));
const docm = () =>
  buildZip([
    {
      name: "[Content_Types].xml",
      method: 8,
      data: '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.ms-word.document.macroEnabled.main+xml"/></Types>',
    },
    { name: "word/document.xml", data: "<root/>", method: 8 },
  ]);
const ACTIONS = "JS,JavaScript,Launch,SubmitForm,ImportData,RichMedia,GoToR,GoToE,EmbeddedFile,EmbeddedFiles,XFA".split(
  ",",
);
// biome-ignore format: one verdict per line
const TABLE: Row[] = [
  ["DROP-02", "a renamed executable", () => concat([enc.encode("MZ"), new Uint8Array(600)]), "pptx", "bad_type"],
  ["DROP-02", "a PDF sent as a deck", validPdf, "pptx", "bad_type"],
  ["DROP-02", "a PDF ending in a zip record", () => concat([validPdf(), validDeck()]), "pdf", "bad_structure"],
  ["DROP-02", "HEIC bytes under a JPEG name", heic, "jpg", "bad_type"],
  ["DROP-02", "text that is a PDF", () => enc.encode("notes\n%PDF-1.4 inside the head"), "txt", "bad_structure"],
  ["DROP-02", "text that is HTML", () => enc.encode("  \n<html><body>"), "csv", "bad_structure"],
  ["DROP-11", "a JPEG ending in a zip", () => concat([validJpeg(), validDeck()]), "jpg", "bad_structure"],
  ["DROP-11", "a PNG with data after IEND", () => concat([png, enc.encode("<script>x</script>")]), "png", "bad_structure"],
  ["DROP-11", "HTML in a JPEG comment", () => validJpeg("<html><script>alert(1)</script>"), "jpg", OK],
  ["DROP-15", "text over 5 MB", () => new Uint8Array(5 * MIB + 1).fill(97), "txt", "too_large"],
  ["VID-01", "an mp4 brand under a mov name", () => validVideo("isom"), "mov", "bad_type"],
  ["VID-01", "HTML after ftyp", () => concat([validVideo().slice(0, 20), enc.encode("<html><script>1</script></html>")]), "mp4", "bad_structure"],
  ["VID-01", "a PDF tail on an MP4", () => concat([validVideo(), enc.encode("%PDF-1.4\n%%EOF\n")]), "mp4", "bad_structure"],
  ["DROP-03", "a vbaProject part", () => validDeck([{ name: "ppt/vbaProject.bin", data: "x" }]), "pptx", "macro_content"],
  ["DROP-03", "any .bin part", () => validDeck([{ name: "ppt/embeddings/oleObject1.bin", data: "x" }]), "pptx", "macro_content"],
  ["DROP-14", "an external oleObject relationship", () => withRels(rels("oleObject")), "pptx", "macro_content"],
  ["DROP-14", "a docm macro type under a docx name", docm, "docx", "macro_content"],
  ["DROP-12", "a clean .ppt", () => buildCfb(["PowerPoint Document", "Current User"]), "ppt", OK],
  ["DROP-12", "a macro storage", () => buildCfb(["WordDocument", "Macros", "VBA"]), "doc", "macro_content"],
  ["DROP-12", "an ObjectPool", () => buildCfb(["WordDocument", "ObjectPool"]), "doc", "macro_content"],
  ["DROP-12", "a document stream that is a storage", () => buildCfb(["WordDocument"], { storages: ["WordDocument"] }), "doc", "bad_structure"],
  ["DROP-13", "a clean PDF with an OpenAction to a page", () => pdfBody("<< /OpenAction [ 1 0 R /Fit ] >>"), "pdf", OK],
  ["DROP-13", "a hex-escaped /JavaScript", () => pdfBody("<< /J#61vaScript 1 0 R >>"), "pdf", "macro_content"],
  ["DROP-13", "/Encrypt", () => pdfBody("trailer << /Encrypt 9 0 R >>"), "pdf", "encrypted"],
  ["DROP-13", "an object stream no reader can inflate", () => pdfBody("5 0 obj\n<< /Type /ObjStm /Filter /LZWDecode >>\nstream\nxx\nendstream"), "pdf", "bad_structure"],
  ...ACTIONS.map((name): Row => ["DROP-13", `/${name}`, () => pdfBody(`<< /${name} 4 0 R >>`), "pdf", "macro_content"]),
  ...HOSTILE.map(([name, build, found]): Row => ["DROP-13", name, build, "pdf", found.join() === "unscannable" ? "bad_structure" : "macro_content"]),
  ["DROP-04", "a declared total over 1 GiB", () => bomb({ declaredUncompressed: 1024 * MIB, declaredCompressed: 9e8 }), "pptx", "bad_structure"],
  ["DROP-04", "an entry compressed over 200 to 1", () => bomb({ declaredUncompressed: 200 * MIB, declaredCompressed: 1000 }), "pptx", "bad_structure"],
  ["DROP-04", "a sizeable entry with no compressed bytes", () => bomb({ method: 0, declaredUncompressed: 1_000_000, declaredCompressed: 0 }), "pptx", "bad_structure"],
  ["DROP-04", "a Zip64 locator", zip64, "pptx", "bad_structure"],
  ["DROP-04", "5,001 entries", () => entries(5001), "pptx", "bad_structure"],
  ["DROP-04", "a content-types part inflating past 256 KiB", () => validDeck([], `<Types>${" ".repeat(400_000)}</Types>`), "pptx", "bad_structure"],
];

guestOn("the verdict table", () => {
  it.each(TABLE)("%s %s", async (_row, _label, build, declared, expected) => {
    expect(await check(build(), declared)).toEqual(expected === OK ? { ok: true, type: declared } : refused(expected));
  });

  it("VID-01 accepts every allowed brand under its own extension", async () => {
    for (const brand of "isom,iso2,iso4,iso5,iso6,mp41,mp42,mp71,avc1,dash,M4V ,M4VP,3gp4,3gp5,XAVC".split(",")) {
      expect(await check(validVideo(brand), "mp4"), brand).toEqual({ ok: true, type: "mp4" });
    }
  });

  it("DROP-02 refuses every pair of declared and detected types that differ", async () => {
    const files = {
      pptx: validDeck(),
      pdf: validPdf(),
      jpg: validJpeg(),
      png,
      gif: validGif(),
      webp: validWebp(),
      heic: validHeic(),
    } as const;
    for (const declared of Object.keys(files) as (keyof typeof files)[]) {
      for (const sent of Object.keys(files) as (keyof typeof files)[]) {
        if (declared !== sent)
          expect(await check(files[sent], declared), `${sent} as ${declared}`).toEqual(refused("bad_type"));
      }
    }
  });

  it("DROP-13 accepts what every producer writes, and the chunked scan agrees with the whole scan at any window", async () => {
    for (const [name, build] of CLEAN) expect(await check(build(), "pdf"), name).toEqual({ ok: true, type: "pdf" });
    const objStm = deflateSync(enc.encode("<< /S /JavaScript >>"));
    const body = concat([
      enc.encode(
        `%PDF-1.5\n${"0 0 obj << /F (pad) >> endobj\n".repeat(600)}5 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${objStm.length} >>\nstream\n`,
      ),
      objStm,
      enc.encode("\nendstream\nendobj\n%%EOF\n"),
    ]);
    const whole = await scanPdf(body);
    expect(whole).toMatchObject({ ok: false, found: ["JavaScript"] });
    for (const size of [1, 7, 4096, 8193, body.length + 5]) {
      let at = 0;
      const next = async () => {
        if (at >= body.length) return null;
        at += size;
        return body.slice(at - size, at);
      };
      expect(await scanPdfChunks(next), `window ${size}`).toEqual(whole);
    }
  });

  it("DROP-16 a PNG, JPEG, GIF or WebP over 100 megapixels is too_large, 48 MP passes", async () => {
    const forms = {
      jpg: (w: number, h: number) => validJpeg("x", w, h),
      png: validPng,
      gif: validGif,
      webp: validWebp,
    } as const;
    for (const [type, build] of Object.entries(forms) as [keyof typeof forms, (w: number, h: number) => Uint8Array][]) {
      expect(await check(build(10_001, 10_001), type), type).toEqual(refused("too_large"));
      expect(await check(build(8000, 6000), type), type).toEqual({ ok: true, type });
    }
    expect(await check(validPng(30_000, 30_000), "png")).toEqual(refused("too_large"));
  });

  it("DROP-16 a GIF frame past its screen is bad_structure, a 20,000 px first frame too_large", async () => {
    const frame = (w: number, h: number) =>
      concat([new Uint8Array([0x2c, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, 0]), new Uint8Array([2, 0])]);
    const gif = (...frames: Uint8Array[]) =>
      concat([enc.encode("GIF89a"), new Uint8Array([100, 0, 100, 0, 0, 0, 0]), ...frames, new Uint8Array([0x3b])]);
    expect(await check(gif(frame(100, 100), frame(101, 100)), "gif")).toEqual(refused("bad_structure"));
    expect(await check(gif(frame(20_000, 20_000)), "gif")).toEqual(refused("too_large"));
  });
});

/** A sparse object: the seed at both ends, zeros between, recording every read's length. */
function sparse(seed: Uint8Array, size: number) {
  const reads: number[] = [];
  const object: RangeReader = {
    size,
    read: async (offset, length) => {
      reads.push(length);
      const out = new Uint8Array(Math.max(0, Math.min(length, size - offset)));
      for (let i = 0; i < out.length; i++) {
        const at = offset + i;
        out[i] =
          at < seed.length
            ? (seed[at] as number)
            : at >= size - seed.length
              ? (seed[at - (size - seed.length)] as number)
              : 0;
      }
      return out;
    },
  };
  return { object, reads };
}

guestOn("DROP-04 memory", () => {
  it.each([
    ["pptx", validDeck],
    ["pdf", validPdf],
    ["jpg", validJpeg],
    ["png", validPng],
    ["mp4", validVideo],
  ] as const)(
    "DROP-04 a %s of 25 and 100 MiB is read in one read up to 16 MiB, else in windows of at most 8 MiB, at most 72 reads",
    async (type, seed) => {
      for (const size of [25 * MIB, 100 * MIB]) {
        const { object, reads } = sparse(seed(), size);
        await validate(object, type);
        expect(reads.length).toBeLessThanOrEqual(72);
        expect(Math.max(0, ...reads)).toBeLessThanOrEqual(size <= 16 * MIB && type !== "pdf" ? size : 8 * MIB);
      }
    },
  );
});

guestOn("the guest drop over HTTP", () => {
  it("DROP-01 a declared length over the cap is too_large before any read, a deck and an image alike, and the session sends again", async () => {
    const { pid } = await guest();
    const big = new Uint8Array(26_214_401);
    expect(await problem(await putDrop(pid, big, { name: "Big.pptx" }))).toEqual([413, "too_large"]);
    const image = await putDrop(pid, big, { name: "Big.jpg", contentType: "image/jpeg" });
    expect(await problem(image)).toEqual([413, "too_large"]);
    const ok = await putDrop(pid, validDeck());
    expect(ok.status).toBe(200);
    await ok.text();
  });

  it("DROP-01 a body with no Content-Length is length_required", async () => {
    const { pid } = await guest();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(validDeck());
        c.close();
      },
    });
    const headers = {
      Origin: ORIGIN,
      Authorization: `Bearer ${pid}`,
      "Content-Type": "application/octet-stream",
      "X-Bloop-Name": "Talk.pptx",
    };
    const res = await exports.default.fetch(
      new Request(`${ORIGIN}/api/drop`, { method: "PUT", headers, body, duplex: "half" } as RequestInit),
    );
    expect(await problem(res)).toEqual([411, "length_required"]);
  });

  it("DROP-02 every refusal leaves no object and keeps the claim, and a good file then lands", async () => {
    const { pid } = await guest();
    const before = await objects();
    const cases: [Uint8Array, string, string, number][] = [
      [concat([enc.encode("MZ"), new Uint8Array(400)]), "Talk.pptx", "bad_type", 415],
      [buildZip([{ name: "word/document.xml", data: "<w/>" }]), "Talk.pptx", "bad_structure", 422],
      [validDeck([{ name: "ppt/vbaProject.bin", data: "x" }]), "Talk.pptx", "macro_content", 422],
    ];
    for (const [bytes, name, code, status] of cases) {
      expect(await problem(await putDrop(pid, bytes, { name })), name).toEqual([status, code]);
    }
    expect(await problem(await putDrop(pid, validDeck(), { contentType: "text/html" }))).toEqual([
      415,
      "unsupported_media_type",
    ]);
    expect(await objects()).toBe(before);
    expect((await api<{ state: string }>("/api/pair/state", { auth: pid })).body.state).toBe("claimed");
    const ok = await putDrop(pid, validJpeg(), { name: "IMG_1.jpg" });
    expect(ok.status).toBe(200);
    await ok.text();
  });

  it("DROP-13 a PDF whose /JavaScript sits in a compressed object stream is refused and nothing is kept", async () => {
    const { pid } = await guest();
    const hostile = (HOSTILE.find(([n]) => n === "JS in an object stream") as (typeof HOSTILE)[number])[1]();
    expect(new TextDecoder("latin1").decode(hostile)).not.toContain("JavaScript");
    const before = await objects();
    expect(await problem(await putDrop(pid, hostile, { name: "Paper.pdf" }))).toEqual([422, "macro_content"]);
    expect(await objects()).toBe(before);
  });

  it.each([
    ["a deck", validDeck(), "Talk.pptx", PPTX, "attachment", "protocol"],
    ["a JPEG", validJpeg(), "Photo.jpg", "image/jpeg", "inline", "view"],
    ["a PDF", validPdf(), "Notes.pdf", "application/pdf", "inline", "pdf"],
    ["an MP4", validVideo("isom", 3000), "Clip.mp4", "video/mp4", "inline", "view"],
    ["a MOV", validVideo("qt  ", 3000), "Clip.MOV", "video/mp4", "inline", "view"],
  ] as const)(
    "DROP-02 and VID-01 %s round-trips and is served as its detected type",
    async (_label, bytes, name, type, disposition, link) => {
      const { links, sock } = await opened(bytes, name);
      const url = (links[link] as string).replace("ms-powerpoint:ofv|u|", "");
      const res = await fetchLink(url);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe(type);
      expect(res.headers.get("Content-Disposition")).toBe(disposition);
      expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
      expect(await lastRow()).toMatchObject({ bytes: bytes.length, deleted_at: null });
      sock.close();
    },
  );

  it("DROP-11 a JPEG holding HTML is accepted and served as image/jpeg, nosniff, under a sandbox CSP", async () => {
    const { links, sock } = await opened(validJpeg("<html><script>1</script></html>"), "Photo.jpg");
    const res = await fetchLink(links.view as string);
    await res.arrayBuffer();
    expect([res.headers.get("Content-Type"), res.headers.get("X-Content-Type-Options")]).toEqual([
      "image/jpeg",
      "nosniff",
    ]);
    expect(res.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox; frame-ancestors 'none'");
    sock.close();
  });

  it("DROP-05 a drop past the live-bytes budget is storage_full and lands once space is freed", async () => {
    const { pid } = await guest();
    const deck = validDeck();
    // Fill the 5 GiB budget with one live row that has no object, leaving room for less than one deck.
    await d1(
      "INSERT INTO guest_file (session_id, r2_key, bytes, type, sha256, name, created_at) VALUES ('fill-1', 'g/fill-1', ?, 'pdf', '', 'f.pdf', ?)",
      5_368_709_120 - deck.length + 1,
      Date.now(),
    );
    try {
      expect(await problem(await putDrop(pid, deck))).toEqual([507, "storage_full"]);
      expect((await api<{ state: string }>("/api/pair/state", { auth: pid })).body.state).toBe("claimed");
    } finally {
      await d1("UPDATE guest_file SET deleted_at = ? WHERE session_id = 'fill-1'", Date.now());
    }
    const ok = await putDrop(pid, deck);
    expect(ok.status).toBe(200);
    await ok.text();
  });

  it("DROP-05 one file per session, and two uploads started together leave one winner", async () => {
    const one = await guest();
    const first = await putDrop(one.pid, validDeck(), { name: "One.pptx" });
    expect(first.status).toBe(200);
    await first.text();
    expect(await problem(await putDrop(one.pid, validDeck(), { name: "Two.pptx" }))).toEqual([409, "already_uploaded"]);
    expect((await api("/api/pair/state", { auth: one.pid })).body).toMatchObject({
      state: "offered",
      items: [{ name: "One.pptx" }],
    });
    const two = await guest();
    const both = await Promise.all([putDrop(two.pid, validDeck()), putDrop(two.pid, validDeck())]);
    await Promise.all(both.map((r) => r.text()));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("DROP-08 a hostile name is stored as text and the path keeps no markup", async () => {
    const { pid, sock } = await guest();
    const res = await putDrop(pid, validDeck(), { name: "<img src=x onerror=alert(1)>‮.pptx" });
    const view = (await res.json()) as { items: { name: string }[] };
    expect(res.status).toBe(200);
    expect(view.items[0]?.name).not.toContain("‮");
    sock.send({ t: "open.click" });
    const open = await sock.waitFor((f) => f.t === "open");
    expect((open.links as { protocol: string }).protocol).toMatch(/\/f\/[A-Za-z0-9_-]{54}\/[A-Za-z0-9.-]+$/);
  });

  it("DROP-09 another session's credential, none and an ended session cannot upload; there is no list or read route", async () => {
    const one = await guest();
    const two = await guest();
    const forged = `${two.scr.ref}.${one.pid.split(".")[1]}`;
    expect(await problem(await putDrop(forged, validDeck()))).toEqual([401, "pairing_invalid"]);
    expect((await putDrop(null, validDeck())).status).toBe(401);
    expect((await api<{ state: string }>("/api/pair/state", { auth: two.pid })).body.state).toBe("claimed");
    const ok = await putDrop(one.pid, validDeck());
    await ok.text();
    const key = String((await lastRow())?.r2_key);
    for (const path of ["/api/drop", "/api/files", `/${key}`]) {
      expect([404, 405, 409], path).toContain((await api(path, { auth: one.pid, method: "GET" })).status);
    }
    expect((await fetchLink(`${ORIGIN}/f/${"A".repeat(54)}/Talk.pptx`)).status).toBe(404);
    await api("/api/cancel", { body: {}, auth: two.pid });
    const ended = await putDrop(two.pid, validDeck());
    await ended.text();
    expect([401, 410]).toContain(ended.status);
  });
});

it("DROP-08 cleanName strips invisible and bidi characters and keeps emoji sequences whole", () => {
  for (const code of [0x0000, 0x00ad, 0x200b, 0x202e, 0x2066, 0xfeff, 0xe0001]) {
    const name = `a${String.fromCodePoint(code)}b.pdf`;
    expect([cleanName(name), isValidName(name)], code.toString(16)).toEqual(["ab.pdf", false]);
  }
  for (const kept of ["\u{1F468}\u200D\u{1F469}.pdf", "می‌خواهم.pdf"]) expect(cleanName(kept)).toBe(kept);
});

describe("VID-04 location strip", () => {
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const cat = (...parts: (Uint8Array | number[])[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
  const text = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const box = (type: string, ...body: (Uint8Array | number[])[]) => {
    const inner = cat(...body);
    return cat(u32(8 + inner.length), text(type), inner);
  };
  const ISO = "+51.5074-000.1278+012.345/";
  const hdlr = (kind = "mdta") => box("hdlr", u32(0), u32(0), text(kind), new Array(13).fill(0));
  const mvhd = box("mvhd", new Array(20).fill(5));
  const key = (name: string) => cat(u32(8 + name.length), text("mdta"), text(name));
  const item = (index: number, value: string) =>
    box(String.fromCharCode(...u32(index)), box("data", u32(1), u32(0), text(value)));
  const xyz = (s: string) => box("©xyz", [0, s.length, 0x15, 0xc7], text(s));
  const iphone = () =>
    box(
      "moov",
      mvhd,
      box(
        "meta",
        hdlr(),
        box("keys", u32(0), u32(2), key("com.apple.quicktime.make"), key("com.apple.quicktime.location.ISO6709")),
        box("ilst", item(1, "Apple"), item(2, ISO)),
      ),
      box("udta", xyz(ISO)),
    );
  const android = () => box("moov", mvhd, box("udta", xyz("+37.3861-122.0839/")));
  const mdat = box("mdat", text("frame-bytes +51.5074 are media"));
  const mov = (moov: Uint8Array) => cat(box("ftyp", text("qt  "), u32(0), text("qt  ")), mdat, moov);
  const mp4 = (moov: Uint8Array) => cat(box("ftyp", text("isom"), u32(0), text("isom")), moov, mdat);
  const fileOf = (bytes: Uint8Array, name = "a.mp4") => new File([bytes as Uint8Array<ArrayBuffer>], name);
  const find = (hay: Uint8Array, needle: string) => String.fromCharCode(...hay).includes(needle);
  const trak = (...kids: Uint8Array[]) => box("trak", box("tkhd", new Array(20).fill(1)), ...kids);
  const timed = (entry: Uint8Array) => trak(box("mdia", box("minf", box("stbl", box("stsd", u32(0), u32(1), entry)))));
  const mebx = (name: string) =>
    box("mebx", new Array(6).fill(0), [0, 1], box("keys", box("keyd", text("mdta"), text(name))));

  it.each([
    ["an iPhone mov", () => mov(iphone()), "+51.5074-000.1278"],
    ["an Android mp4", () => mp4(android()), "+37.3861-122.0839"],
  ])("VID-04 blanks the location in %s and changes no other byte", async (_label, build, secret) => {
    const before = build();
    expect(find(before, secret)).toBe(true);
    const out = await stripLocation(fileOf(before));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const after = new Uint8Array(await out.file.arrayBuffer());
    expect(after.length).toBe(before.length);
    expect(find(after, secret)).toBe(false);
    expect(find(after, "frame-bytes +51.5074")).toBe(true);
    const changed = [...before.keys()].filter((i) => before[i] !== after[i]);
    expect(changed.length).toBeGreaterThan(0);
    for (const i of changed) expect(after[i]).toBe(0);
  });

  it.each([
    ["a GoPro gpmd track", box("moov", mvhd, timed(box("gpmd", new Array(8).fill(0))))],
    ["a mebx track keyed for location", box("moov", mvhd, timed(mebx("com.apple.quicktime.location.ISO6709")))],
    ["a gps box", box("moov", mvhd, box("gps ", new Array(16).fill(1)))],
    ["an XMP_ box", box("moov", mvhd, box("udta", box("XMP_", text("<x:xmpmeta/>"))))],
    [
      "a text track",
      box(
        "moov",
        mvhd,
        trak(box("mdia", hdlr("text"), box("minf", box("stbl", box("stsd", u32(0), u32(1), box("tx3g", [0])))))),
      ),
    ],
  ])("VID-04 refuses %s", async (_label, moov) => {
    expect(await stripLocation(fileOf(mp4(moov)))).toEqual({ ok: false });
  });

  it("VID-04 sends a file with no location, and a mebx track without one, as it is", async () => {
    for (const moov of [box("moov", mvhd), box("moov", mvhd, timed(mebx("com.apple.quicktime.detected-face")))]) {
      const f = fileOf(mp4(moov));
      expect(await stripLocation(f)).toEqual({ ok: true, file: f });
    }
  });
});

describe("SRC-05 the Graph listing", () => {
  const source = (body: unknown) =>
    new GraphFileSource({
      fetch: async () => new Response(JSON.stringify(body), { status: 200 }),
      downloadHosts: ["*.sharepoint.com"],
    });
  const ctx = {
    mode: "live",
    userId: "u1",
    folderId: null,
    accessToken: async () => ({ ok: true, token: "t" }),
  } as never;

  it("SRC-05 lists decks and PDFs newest first and never a .pptm, other type or folder", async () => {
    const res = await source(children).listRecent(ctx, 5);
    expect(res.ok && res.files.map((f) => f.name)).toEqual([
      "Handout.PDF",
      "Lecture 4.pptx",
      "Seminar.pptx",
      "Old lecture.pptx",
    ]);
  });

  it("SRC-05 refuses a .pptm, a folder, and every other extension as file_type_refused", async () => {
    expect(await source(pptmItem).resolve(ctx, "01SYNTHETICMACRO")).toEqual({ ok: false, error: "file_type_refused" });
    for (const name of ["a.ppsm", "a.potm", "a.docx", "a.pptx.exe"]) {
      const res = await source({ id: "01SYNTHETIC", name, size: 1, file: {} }).resolve(ctx, "01SYNTHETIC");
      expect(res, name).toEqual({ ok: false, error: "file_type_refused" });
    }
  });
});

// The library multipart pipeline, over HTTP in proxy mode (the mode the Worker is wired with).
const hex = async (v: string | Uint8Array) =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", typeof v === "string" ? enc.encode(v) : (v as Uint8Array<ArrayBuffer>)),
    ),
  ]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
interface Created {
  uploadId: string;
  fileId: string;
  parts: number;
  partBytes: number;
  done: number[];
  code?: string;
}
const create = async (sid: string, name: string, bytes: number, seed: string, headers: Record<string, string> = {}) =>
  api<Created>("/api/uploads", {
    body: { name, bytes, fingerprint: await hex(seed) },
    headers: { ...cookie(sid).headers, ...headers },
  });
const send = async (sid: string, id: string, n: number, bytes: Uint8Array) => {
  const res = await exports.default.fetch(
    new Request(`${ORIGIN}/api/uploads/${id}/parts/${n}`, {
      method: "PUT",
      headers: { Origin: ORIGIN, ...cookie(sid).headers, "Content-Type": "application/octet-stream" },
      body: bytes,
    }),
  );
  await res.text();
  return res.status;
};
const finish = (sid: string, id: string) =>
  api<{ state: string; file: { id: string; status: string } }>(`/api/uploads/${id}/complete`, {
    body: {},
    headers: cookie(sid).headers,
  });
const counters = async (id: string) =>
  (await d1("SELECT used_bytes AS used, reserved_bytes AS reserved FROM app_user WHERE id = ?", id))[0];
const deck = (n = 64) => validVideo("isom", n);

guestOn("library uploads", () => {
  it("UP-03 another member's upload id is the same 404 as an unknown one on every id route; a wrong Origin is 403", async () => {
    const [owner, other] = [await member(), await member()];
    const bytes = deck();
    const made = await create(owner.sid, "a.mp4", bytes.length, `up3-${owner.id}`);
    expect(made.status).toBe(201);
    const id = made.body.uploadId;
    for (const [method, path, body] of [
      ["POST", "urls", { parts: [1] }],
      ["POST", "parts/1/done", { etag: "a".repeat(32), bytes: 64 }],
      ["POST", "complete", {}],
      ["GET", "", undefined],
      ["DELETE", "", undefined],
    ] as const) {
      const route = (k: string) => `/api/uploads/${k}${path ? `/${path}` : ""}`;
      const foreign = await api(route(id), { method, ...(body ? { body } : {}), headers: cookie(other.sid).headers });
      const missing = await api(route("0".repeat(id.length)), {
        method,
        ...(body ? { body } : {}),
        headers: cookie(other.sid).headers,
      });
      expect([foreign.status, foreign.body], `${method} ${path}`).toEqual([404, missing.body]);
    }
    expect(await send(other.sid, id, 1, bytes)).toBe(404);
    for (const method of ["PUT", "DELETE"]) {
      const res = await api(`/api/uploads/${id}${method === "PUT" ? "/parts/1" : ""}`, {
        method,
        origin: "https://evil.example",
        headers: cookie(owner.sid).headers,
      });
      expect([method, res.status]).toEqual([method, 403]);
    }
    expect((await counters(owner.id))?.reserved).toBe(bytes.length);
  });

  it("UP-02 a part of the wrong length is refused; a size over the cap is too_large before any write", async () => {
    const m = await member();
    const bytes = deck();
    const made = await create(m.sid, "p.mp4", bytes.length, `up2-${m.id}`);
    expect(await send(m.sid, made.body.uploadId, 1, bytes.subarray(1))).toBe(400);
    expect(await send(m.sid, made.body.uploadId, 9, bytes)).toBe(400);
    expect(await d1("SELECT n FROM upload_part WHERE upload_id = ?", made.body.uploadId)).toEqual([]);
    const over = await create(m.sid, "huge.mp4", 524_288_001, `up2o-${m.id}`);
    expect([over.status, over.body.code]).toEqual([413, "too_large"]);
    expect((await d1("SELECT count(*) AS n FROM upload WHERE user_id = ?", m.id))[0]?.n).toBe(1);
  });

  it("UP-04 DELETE cancels, returns the reservation and repeats as a no-op; the part route then answers 410", async () => {
    const m = await member();
    const bytes = deck();
    const made = await create(m.sid, "gone.mp4", bytes.length, `up4-${m.id}`);
    expect((await counters(m.id))?.reserved).toBe(bytes.length);
    for (let i = 0; i < 2; i++)
      expect(
        (await api(`/api/uploads/${made.body.uploadId}`, { method: "DELETE", headers: cookie(m.sid).headers })).status,
      ).toBe(204);
    expect(await counters(m.id)).toEqual({ used: 0, reserved: 0 });
    expect(await send(m.sid, made.body.uploadId, 1, bytes)).toBe(410);
  });

  it("UP-05 a name that declares a type the bytes are not is refused and costs no quota; an unknown extension is refused at create", async () => {
    const m = await member();
    const bytes = enc.encode("MZ not a deck at all");
    const made = await create(m.sid, "deck.pptx", bytes.length, `up5-${m.id}`);
    expect(await send(m.sid, made.body.uploadId, 1, bytes)).toBe(200);
    expect((await finish(m.sid, made.body.uploadId)).body).toMatchObject({
      state: "refused",
      file: { status: "refused" },
    });
    expect(await counters(m.id)).toEqual({ used: 0, reserved: 0 });
    expect((await create(m.sid, "run.exe", 20, `up5b-${m.id}`)).body.code).toBe("bad_type");
  });

  it("UP-08 proxy mode takes no part list, no confirmation and no last part on complete, and changes nothing", async () => {
    const m = await member();
    const bytes = deck();
    const made = await create(m.sid, "r.mp4", bytes.length, `up8-${m.id}`);
    const id = made.body.uploadId;
    const post = (path: string, body: object) =>
      api(`/api/uploads/${id}/${path}`, { body, headers: cookie(m.sid).headers });
    expect((await post("complete", { parts: [{ n: 1, etag: "a".repeat(32) }] })).status).toBe(400);
    expect((await post("complete", { n: 1, etag: "zz", bytes: 64 })).status).toBe(400);
    expect((await post("parts/1/done", { etag: "a".repeat(32), bytes: 64 })).status).toBe(400);
    expect((await counters(m.id))?.reserved).toBe(bytes.length);
  });

  it("UP-02 and UP-13 a small file creates, stores, completes ready with its SHA-256 and the CRC-32 of the stored bytes", async () => {
    const m = await member();
    const bytes = deck();
    const made = await create(m.sid, "clip.mp4", bytes.length, `up13-${m.id}`);
    expect(made.body).toMatchObject({ parts: 1, partBytes: 16_777_216, done: [] });
    expect(await send(m.sid, made.body.uploadId, 1, bytes)).toBe(200);
    const done = await finish(m.sid, made.body.uploadId);
    expect(done.body).toMatchObject({ state: "ready", file: { id: made.body.fileId, status: "ready" } });
    expect(await counters(m.id)).toEqual({ used: bytes.length, reserved: 0 });
    const [file] = await d1("SELECT status, ext, sha256, crc32 FROM library_file WHERE id = ?", made.body.fileId);
    expect(file).toMatchObject({ status: "ready", ext: "mp4", crc32: crc32(bytes) });
    expect(file?.sha256).toBe(await hex(bytes));
  });

  it("LIB-02 race: twelve 500 MiB creates against a 5 GiB quota admit exactly ten", async () => {
    const m = await member();
    const size = 524_288_000;
    const replies = await Promise.all(
      Array.from({ length: 12 }, (_, i) => create(m.sid, `race${i}.mp4`, size, `race-${m.id}-${i}`)),
    );
    expect(replies.filter((r) => r.status === 201)).toHaveLength(10);
    expect(replies.filter((r) => r.status !== 201).map((r) => r.body.code)).toEqual([
      "quota_exceeded",
      "quota_exceeded",
    ]);
    expect(await counters(m.id)).toEqual({ used: 0, reserved: 10 * size });
  });

  it("LIB-06 a rename keeps the extension and refuses what the name rule refuses", async () => {
    const m = await member();
    const id = `r-${m.id}`;
    await d1(
      "INSERT INTO library_file (id, user_id, name, ext, bytes, version, r2_key, status, created_at, updated_at, crc32) VALUES (?, ?, 'a.pptx', 'pptx', 100, 1, ?, 'ready', 1, 1, 0)",
      id,
      m.id,
      `u/${m.id}/${id}/v1/orig`,
    );
    const patch = (body: object) =>
      api(`/api/library/${id}`, { method: "PATCH", body, headers: cookie(m.sid).headers });
    const ok = await patch({ name: "Lecture 5" });
    expect([ok.status, ok.body.name]).toEqual([200, "Lecture 5.pptx"]);
    expect([(await patch({ name: "a/b" })).status, (await patch({ name: "‮.pptx" })).status]).toEqual([400, 400]);
    expect((await patch({ name: "x", selected: true })).status).toBe(400);
  });
});

/** The pipeline's deps over the real bindings, with a clock and a spend client the case may bend. */
async function pipeline(over: { direct?: boolean; now?: () => number; refuseB?: () => boolean } = {}): Promise<Deps> {
  const parsed = parseConfig(env as never);
  if (!parsed.ok) throw new Error(parsed.problems.join());
  const d = await uploadDepsFor(env, parsed.config);
  const spend = Object.create(d.spend, {
    charge: {
      value: async (cls: "A" | "B", n: number) =>
        over.refuseB?.() && cls === "B"
          ? { ok: false, reason: "cap_hit", meter: "r2_class_b", period: "month", scope: "all", retryAfterSeconds: 7 }
          : d.spend.charge(cls, n),
    },
  });
  const presigner: Presigner = {
    part: async (row, n, bytes) => ({
      url: `https://r2.example/${row.r2Key}?partNumber=${n}&len=${bytes}`,
      expiresAt: 1,
    }),
  };
  return {
    ...d,
    spend,
    ...(over.now ? { now: over.now } : {}),
    ...(over.direct
      ? {
          presigner,
          config: {
            ...d.config,
            library: { ...d.config.library, uploadMode: "direct" as const, partBytes: 5_242_880 },
          },
        }
      : {}),
  };
}
guestOn("the pipeline below the routes", () => {
  it("UP-02 a stored size that differs from the declared one is refused at complete and the reservation returns", async () => {
    const m = await member();
    const d = await pipeline();
    const bytes = deck();
    const made = await createLibrary(d, m.id, {
      name: "s.mp4",
      bytes: bytes.length,
      fingerprint: await hex(m.id),
      idemKey: null,
    });
    if (!made.ok) throw new Error(JSON.stringify(made.error));
    const row = (await store.get(d.db, made.value.answer.uploadId)) as store.UploadRow;
    expect(await putPart(d, row, 1, new Blob([bytes as Uint8Array<ArrayBuffer>]).stream(), bytes.length)).toMatchObject(
      {
        ok: true,
      },
    );
    const lying = { ...d, mp: Object.create(d.mp, { head: { value: async () => ({ size: bytes.length + 1 }) } }) };
    expect(await completeLibrary(lying, row)).toMatchObject({ ok: false, error: "size_mismatch" });
    expect(await counters(m.id)).toEqual({ used: 0, reserved: 0 });
    expect(await env.LIBRARY.head(row.r2Key)).toBeNull();
  });

  it("UP-01 a direct URL names one part of one key, is minted for a pending part only, three per part", async () => {
    const m = await member();
    const d = await pipeline({ direct: true });
    const bytes = 11 * MIB;
    const made = await createLibrary(d, m.id, {
      name: "a.mp4",
      bytes,
      fingerprint: await hex(m.id),
      idemKey: null,
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const row = (await store.get(d.db, made.value.answer.uploadId)) as store.UploadRow;
    expect(made.value.answer.mode).toBe("direct");
    expect(made.value.answer.urls.map((u) => u.n)).toEqual([1, 2, 3]);
    for (const u of made.value.answer.urls) expect(u.url).toContain(`${row.r2Key}?partNumber=${u.n}&len=`);
    await store.recordPart(d.db, row.id, 2, "e".repeat(32), 5 * MIB, Date.now());
    const wanted = await urlsFor(d, row, [1, 2]);
    expect(wanted.ok && wanted.value.map((u) => u.n)).toEqual([1]);
    expect(await urlsFor(d, row, [4])).toMatchObject({ ok: false, error: "bad_request" });
    // Create minted three, the batch above one more; the budget is three per part.
    for (let minted = 4; minted < 9; minted++) expect(await urlsFor(d, row, [1])).toMatchObject({ ok: true });
    expect(await urlsFor(d, row, [1])).toMatchObject({ ok: false, error: "rate_limited" });
    await abortLibrary(d, row);
    expect(await urlsFor(d, (await store.get(d.db, row.id)) as store.UploadRow, [1])).toMatchObject({
      ok: false,
      error: "upload_gone",
    });
  });

  it("UP-12 an unsettled check stays checking, the sweep re-checks past the claim window, and past a day refuses it", async () => {
    const clock = { now: Date.now() };
    let refuse = true;
    const d = await pipeline({ now: () => clock.now, refuseB: () => refuse });
    const m = await member();
    const bytes = deck();
    const settle = async (seed: string) => {
      const made = await createLibrary(d, m.id, {
        name: "c.mp4",
        bytes: bytes.length,
        fingerprint: await hex(seed),
        idemKey: null,
      });
      if (!made.ok) throw new Error(JSON.stringify(made.error));
      const row = (await store.get(d.db, made.value.answer.uploadId)) as store.UploadRow;
      await env.LIBRARY.put(row.r2Key, bytes);
      const part = await d.mp.part(
        row.r2Key,
        row.r2UploadId,
        1,
        new Blob([bytes as Uint8Array<ArrayBuffer>]).stream(),
        bytes.length,
      );
      await store.recordPart(d.db, row.id, 1, part, bytes.length, clock.now);
      expect(await completeLibrary(d, row)).toMatchObject({ ok: true, value: { state: "checking" } });
      return row;
    };
    const status = async (fileId: string) =>
      (await d1("SELECT status, refusal FROM library_file WHERE id = ?", fileId))[0];
    const first = await settle(`${m.id}-a`);
    expect(await counters(m.id)).toMatchObject({ used: bytes.length, reserved: 0 });
    clock.now += 10_000;
    expect(await sweepUploads(d, 50)).toMatchObject({ rechecked: 0 });
    expect((await status(first.fileId))?.status).toBe("checking");
    refuse = false;
    clock.now += store.CLAIM_MS;
    expect(await sweepUploads(d, 50)).toMatchObject({ rechecked: 1 });
    expect(await status(first.fileId)).toEqual({ status: "ready", refusal: null });
    refuse = true;
    const second = await settle(`${m.id}-b`);
    clock.now += 24 * 3_600_000 + 1;
    expect(await sweepUploads(d, 50)).toMatchObject({ refused: 1 });
    expect(await status(second.fileId)).toEqual({ status: "refused", refusal: "service_busy" });
    expect(await env.LIBRARY.head(second.r2Key)).toBeNull();
    expect(await counters(m.id)).toMatchObject({ used: bytes.length, reserved: 0 });
  });
});

describe("the converter", () => {
  const JOB = "f1_v1_a1";
  const ctx = (ext = "pptx", profile = PROFILES.full) => ({ jobId: JOB, ext, profile });
  const stub = (pages = 3, profile = PROFILES.full) =>
    buildStubOutputs(JOB, "pptx", profile, "b".repeat(64), { pages, notes: [2] });

  it("CONV-01 the container starts with the internet off, the pinned image, standard-2, and no intercept", () => {
    const starts: unknown[] = [];
    const touched: string[] = [];
    const container = {
      running: false,
      images: { converter: "registry.example/converter@sha256:abc" },
      start: (o: unknown) => starts.push(o),
      destroy: async () => undefined,
      setInactivityTimeout: async () => undefined,
      getTcpPort: () => ({ fetch: async () => new Response("ok") }),
      interceptOutboundHttp: () => touched.push("http"),
      interceptAllOutboundHttp: () => touched.push("all"),
      interceptOutboundHttps: () => touched.push("https"),
    };
    realPort({ container } as never).start({ BLOOP_MAX_INPUT: "1" }, "standard-2");
    expect(starts).toEqual([
      {
        image: "registry.example/converter@sha256:abc",
        instance: "standard-2",
        enableInternet: false,
        env: { BLOOP_MAX_INPUT: "1" },
        labels: { app: "bloop-converter" },
      },
    ]);
    expect(touched).toEqual([]);
    expect(() => realPort({ container: { images: {} } } as never).start({}, "standard-2")).toThrow();
  });

  it("CONV-07 a crashed container is retried as a second attempt on a new job; a stale run id is refused", async () => {
    const m = await member();
    const fileId = `f${crypto.randomUUID().slice(0, 12)}`;
    const key = `u/${m.id}/${fileId}/v1/orig`;
    await env.LIBRARY.put(key, "BLOOP-STUB:crash_once".padEnd(1000));
    await d1(
      "INSERT INTO library_file (id, user_id, name, ext, bytes, sha256, version, r2_key, status, created_at, updated_at, crc32) VALUES (?, ?, 'a.pptx', 'pptx', 1000, ?, 1, ?, 'ready', 0, 0, 0)",
      fileId,
      m.id,
      "a".repeat(64),
      key,
    );
    const queued = await startConversion(convertDepsFor(env), {
      ownerKind: "library",
      fileId,
      version: 1,
      profile: "full",
      scope: m.id,
      target: { kind: "library", userId: m.id },
    });
    expect(queued).toEqual({ state: "queued" });
    const stub = converterStub(env, fileId, 1);
    expect(await stub.cancel("other")).toBe("wrong_run");
    for (let i = 0; i < 60 && (await runDurableObjectAlarm(stub)); i++);
    expect(await readRun(dbOf(env.DB), fileId, 1)).toMatchObject({ status: "done", attempts: 2 });
  });

  it("CONV-04 a manifest that is not ours, has an extra, missing or duplicate file, or too much is refused", async () => {
    const { manifest } = await stub();
    const demo = await stub(2, PROFILES.demo);
    const files = (m: typeof manifest, ...more: Record<string, unknown>[]) => ({ ...m, files: [...m.files, ...more] });
    const swell = (path: string, size: number) => ({
      ...demo.manifest,
      files: demo.manifest.files.map((f) => (f.path === path ? { ...f, size } : f)),
    });
    expect(checkManifest(manifest, ctx())).toMatchObject({ ok: true });
    expect(checkManifest({ ...manifest, jobId: "other" }, ctx())).toEqual({ ok: false, reason: "job_id" });
    expect(checkManifest(files(manifest, manifest.files[0] as never), ctx())).toMatchObject({
      reason: "duplicate_path",
    });
    const evil = { path: "evil.html", size: 1, sha256: "a".repeat(64), type: "text/html" };
    expect(checkManifest(files(manifest, evil), ctx())).toMatchObject({ reason: "path_grammar" });
    const missing = manifest.files.filter((f) => f.path !== "s/2/1920.webp");
    expect(checkManifest({ ...manifest, files: missing }, ctx())).toMatchObject({ reason: "path_set" });
    expect(checkManifest(swell("s/1/1920.webp", 41 * MIB), ctx("pptx", PROFILES.demo))).toMatchObject({
      reason: "file_cap",
    });
    expect(checkManifest(swell("doc.pdf", 201 * MIB), ctx("pptx", PROFILES.demo))).toMatchObject({
      reason: "total_cap",
    });
    expect(["s/0/1920.webp", "../x", "S/1/1920.webp", "m/0.mp4 "].map(parsePath)).toEqual([null, null, null, null]);
  });

  it("CONV-04 a piece with a wrong size, hash or header is refused and nothing passes", async () => {
    const through = async (body: Uint8Array, declared: { size?: number; sha256?: string } = {}) => {
      const source = new Blob([body as Uint8Array<ArrayBuffer>]).stream();
      const piece = { size: declared.size ?? body.length, sha256: declared.sha256 ?? (await sha256Hex(body)) };
      return collect(source.pipeThrough(pieceGuard("doc.pdf", piece, {})), MIB);
    };
    const pdf = pdfBody("1 0 obj<<>>endobj");
    await through(pdf);
    await expect(through(pdf, { size: pdf.length - 1 })).rejects.toThrow();
    await expect(through(pdf, { sha256: "0".repeat(64) })).rejects.toThrow();
    await expect(through(enc.encode("not a pdf at all, no header"))).rejects.toThrow();
  });

  it("CONV-10 bundle keys sit under d/, notes only under n/, and every other name is refused", async () => {
    const prefix = "u/u1/f1/v1";
    expect(outputKey(prefix, "slides.json")).toBe("u/u1/f1/v1/d/slides.json");
    expect(outputKey(prefix, "s/1/480.webp")).toBe("u/u1/f1/v1/d/s/1/480.webp");
    expect(outputKey(prefix, "notes.json")).toBe("u/u1/f1/v1/n/notes.json");
    for (const rel of [
      "../x",
      "/slides.json",
      "s/2/1920.webp",
      "meta.json",
      "d/slides.json",
      "S/1920.pack",
      "x.html",
    ]) {
      expect(() => outputKey(prefix, rel), rel).toThrow(RangeError);
    }
    const stored = [...storedPaths("slides", [1920, 480]), ...storedPaths("notes", [])];
    const list = bundleAllowlist({ files: stored.map((path) => ({ path })) });
    expect(list).toContain("slides.json");
    expect(list.includes("notes.json")).toBe(false);
    for (const path of list) expect(() => outputKey("p", path), path).not.toThrow();
  });
});

describe("GUEST_DROP off", () => {
  it.runIf(OFF)(
    "DROP-06 policy off: a guest claim and an owner scan's drop are drop_disabled, a demo screen takes one",
    async () => {
      const live = await screen("live");
      expect((await claim(live.code, "guest")).body).toMatchObject({ code: "drop_disabled" });
      const owner = await claim(live.code, "owner");
      expect(owner.status).toBe(200);
      expect(await problem(await putDrop(owner.body.pid, validDeck()))).toEqual([403, "drop_disabled"]);
      const phone = await claim((await screen("demo")).code, "guest");
      const ok = await putDrop(phone.body.pid, validDeck());
      expect(ok.status).toBe(200);
      await ok.text();
    },
  );
});
