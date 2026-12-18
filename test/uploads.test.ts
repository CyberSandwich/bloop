// What may come in and what it costs: the hostile file table, the guest drop, the library multipart pipeline, quota
// races, the converter's output checks (the GUEST_DROP off switch is guest-drop-off.test.ts).
import { runDurableObjectAlarm } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stripLocation } from "../public/js/core/video.js";
import { dbOf } from "../src/worker/auth/db.ts";
import { parseConfig } from "../src/worker/config.ts";
import { convertDepsFor } from "../src/worker/convert/deps.ts";
import { bundleAllowlist, outputKey } from "../src/worker/convert/keys.ts";
import { checkManifest, checkMeta, parsePath, pieceGuard, storedPaths } from "../src/worker/convert/outputs.ts";
import { realPort } from "../src/worker/convert/port.ts";
import { PROFILES } from "../src/worker/convert/profile.ts";
import { readRun } from "../src/worker/convert/results.ts";
import { startConversion } from "../src/worker/convert/start.ts";
import { buildStubOutputs } from "../src/worker/convert/stub-outputs.ts";
import { crc32 } from "../src/worker/crc32.ts";
import { sha256Hex } from "../src/worker/ids.ts";
import { fileRow } from "../src/worker/library/store.ts";
import { GraphFileSource } from "../src/worker/seams/file-source/graph.ts";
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
  urlsFor,
} from "../src/worker/uploads/pipeline.ts";
import * as store from "../src/worker/uploads/store.ts";
import { sweepUploads } from "../src/worker/uploads/sweep.ts";
import { buildCfb } from "./cfb-builder.ts";
import children from "./fixtures/graph/children.json";
import {
  api,
  cookie,
  d1,
  fetchLink,
  hex,
  member,
  ORIGIN,
  opened,
  pair,
  type Staged,
  screen,
  screenSocket,
  stagePut,
} from "./harness.ts";
import { CLEAN, HOSTILE } from "./pdf-corpus.ts";
import {
  buildZip,
  concat,
  reader,
  validDeck,
  validGif,
  validJpeg,
  validPdf,
  validPng,
  validVideo,
  validWebp,
} from "./zip-builder.ts";

const enc = new TextEncoder();
const MIB = 1024 * 1024;

afterEach(() => {
  vi.useRealTimers();
});

type Declared = Parameters<typeof validate>[1];
const check = (bytes: Uint8Array, declared: Declared) => validate(reader(bytes), declared);
const refused = (error: string) => ({ ok: false, error });
const problem = (res: Staged) => [res.status, res.body.code];

/** A live screen and a phone that claimed it as a guest, with the screen's socket. */
async function guest() {
  const scr = await screen("live");
  const sock = await screenSocket(scr.sid);
  const { pid } = await pair(scr.code, "guest");
  return { scr, sock, pid };
}
/** The one guest object count; a refusal must leave it unchanged. */
const objects = async () => (await env.GUEST_FILES.list({ prefix: "g/" })).objects.length;
const lastRow = async () => (await d1("SELECT * FROM guest_item ORDER BY created_at DESC, rowid DESC LIMIT 1"))[0];

// The verdict table: [row, claim, bytes, declared type, expected error or "ok"].
const OK = "ok";
const pdfBody = (body: string) => enc.encode(`%PDF-1.5\n${body}\n%%EOF\n`);
const png = validPng();
const bomb = (over: object) => validDeck([{ name: "ppt/media/a.xml", data: "x", method: 8, ...over }]);
const rels = (type: string, extra = ' TargetMode="External"') =>
  `<Relationships><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="https://example.com/a"${extra}/></Relationships>`;
const withRels = (xml: string) => validDeck([{ name: "ppt/_rels/presentation.xml.rels", data: xml, method: 8 }]);
type Row = [row: string, label: string, bytes: () => Uint8Array, declared: Declared, expected: string];
const heic = () => concat([new Uint8Array([0, 0, 0, 0x18]), enc.encode("ftypheic"), new Uint8Array(64)]);
/** A HEIF still's head: its `ftyp` box, then the `meta` box a still opens with. */
const heif = () =>
  concat([
    new Uint8Array([0, 0, 0, 0x18]),
    enc.encode("ftypmif1\0\0\0\0mif1heic"),
    new Uint8Array([0, 0, 0, 8]),
    enc.encode("meta"),
    new Uint8Array(32),
  ]);
const zip64 = () => {
  const z = validDeck();
  const locator = new Uint8Array([0x50, 0x4b, 0x06, 0x07, ...new Array(16).fill(0)]);
  return concat([z.slice(0, z.length - 22), locator, z.slice(z.length - 22)]);
};
const entries = (n: number) =>
  validDeck(Array.from({ length: n }, (_, i) => ({ name: `ppt/slides/s${i}.xml`, data: "" })));
const DOCM_TYPES =
  '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.ms-word.document.macroEnabled.main+xml"/></Types>';
const docm = () =>
  buildZip([
    { name: "[Content_Types].xml", method: 8, data: DOCM_TYPES },
    { name: "word/document.xml", data: "<root/>", method: 8 },
  ]);
const ODF_TEXT = "application/vnd.oasis.opendocument.text";
const fileEntry = (path: string, type: string) =>
  `<manifest:file-entry manifest:full-path="${path}" manifest:media-type="${type}"/>`;
/** An ODF package of `mimetype`, its manifest (holding `entries`) and content, plus `extra` parts. */
const odf = (mimetype = ODF_TEXT, entries = "", extra: { name: string; data: string }[] = []) =>
  buildZip([
    { name: "mimetype", data: mimetype, method: 0 },
    { name: "content.xml", data: "<office:document-content/>", method: 8 },
    {
      name: "META-INF/manifest.xml",
      data: `<manifest:manifest>${fileEntry("/", mimetype)}${fileEntry("content.xml", "text/xml")}${entries}</manifest:manifest>`,
      method: 8,
    },
    ...extra.map((e) => ({ ...e, method: 8 as const })),
  ]);
const ENCRYPTED = `<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"><manifest:encryption-data manifest:checksum="x"/></manifest:file-entry>`;
const rtf = (body: string) => enc.encode(`{\\rtf1\\ansi ${body}}`);
/** `\objdata` split by the RTF scan's first window edge (8 MiB): its backslash the window's last byte. */
const rtfAcrossWindows = () => rtf(`${" ".repeat(8 * MIB - 14)}{\\objdata 01}`);
// biome-ignore format: one action name list
const ACTIONS = "JS,JavaScript,Launch,SubmitForm,ImportData,RichMedia,GoToR,GoToE,EmbeddedFile,EmbeddedFiles,XFA".split(",");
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
  ["DROP-12", "a clean .pps", () => buildCfb(["PowerPoint Document", "Current User"]), "pps", OK],
  ["DROP-20", "a clean .rtf", () => rtf("Hello {\\b world}\\par"), "rtf", OK],
  ["DROP-20", "an RTF OLE object", () => rtf("{\\object\\objemb{\\*\\objdata 0105000002000000}}"), "rtf", "macro_content"],
  ["DROP-20", "RTF raw binary", () => rtf("{\\bin4 abcd}"), "rtf", "macro_content"],
  ["DROP-20", "an RTF attached template", () => rtf("{\\*\\template http://example.com/t.dotm}"), "rtf", "macro_content"],
  ["DROP-20", "an RTF object across the scan's window edge", rtfAcrossWindows, "rtf", "macro_content"],
  ["DROP-20", "text under an RTF name", () => enc.encode("plain words"), "rtf", "bad_type"],
  ["DROP-02", "an RTF under a text name", () => rtf("x"), "txt", "bad_structure"],
  ["DROP-19", "a clean .odt", () => odf(), "odt", OK],
  ["DROP-19", "a clean .ods", () => odf("application/vnd.oasis.opendocument.spreadsheet"), "ods", OK],
  ["DROP-19", "an .odt under an .odp name", () => odf(), "odp", "bad_type"],
  ["DROP-19", "an ODF with no manifest", () => buildZip([{ name: "mimetype", data: ODF_TEXT }, { name: "content.xml", data: "<x/>" }]), "odt", "bad_structure"],
  ["DROP-19", "an ODF Basic macro", () => odf(ODF_TEXT, "", [{ name: "Basic/Standard/Module1.xml", data: "<x/>" }]), "odt", "macro_content"],
  ["DROP-19", "an ODF script", () => odf(ODF_TEXT, "", [{ name: "Scripts/python/run.py", data: "x" }]), "odt", "macro_content"],
  ["DROP-19", "an ODF OLE object", () => odf(ODF_TEXT, fileEntry("Object 1", "application/vnd.sun.star.oleobject")), "odt", "macro_content"],
  ["DROP-19", "an encrypted ODF", () => odf(ODF_TEXT, ENCRYPTED), "odt", "encrypted"],
  ["DROP-19", "an OLE object under another manifest prefix", () => odf(ODF_TEXT, '<m:file-entry m:full-path="Object 1" m:media-type="application/vnd.sun.star.oleobject"/>'), "odt", "macro_content"],
  ["DROP-19", "a manifest entry with no media type", () => odf(ODF_TEXT, '<manifest:file-entry manifest:full-path="Object 1"/>'), "odt", "bad_structure"],
  ["DROP-19", "a part left out of the manifest", () => odf(ODF_TEXT, "", [{ name: "Object 1", data: "x" }]), "odt", "bad_structure"],
  ["DROP-19", "an embedded document's Basic", () => odf(ODF_TEXT, fileEntry("Object 1/Basic/m.xml", "text/xml"), [{ name: "Object 1/Basic/m.xml", data: "<x/>" }]), "odt", "macro_content"],
  ["DROP-19", "an ODF that is also OOXML", () => odf(ODF_TEXT, fileEntry("[Content_Types].xml", "text/xml"), [{ name: "[Content_Types].xml", data: "<Types/>" }]), "odt", "bad_structure"],
  ["DROP-19", "an OOXML deck that is also ODF", () => validDeck([{ name: "mimetype", data: ODF_TEXT }]), "pptx", "bad_structure"],
  ["DROP-19", "a part name with a .. step", () => validDeck([{ name: "ppt/../ppt/x.xml", data: "<x/>" }]), "pptx", "bad_structure"],
  ["DROP-20", "an RTF INCLUDEPICTURE field", () => rtf('{\\field{\\*\\fldinst INCLUDEPICTURE "http://example.com/a.png"}}'), "rtf", "macro_content"],
  ["DROP-20", "an RTF DDEAUTO field", () => rtf('{\\field{\\*\\fldinst ddeauto c:\\\\x.exe}}'), "rtf", "macro_content"],
  ["DROP-14", "a clean .ppsx", () => validDeck(), "ppsx", OK],
  ["VID-01", "an .m4v keeps its own type", () => validVideo("M4V "), "m4v", OK],
  ["DROP-02", "a .heif keeps its own type", heif, "heif", OK],
  ["DROP-11", "a .jpeg keeps its own type", () => validJpeg(), "jpeg", OK],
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

describe("the verdict table", () => {
  it.each(TABLE)("%s %s", async (_row, _label, build, declared, expected) => {
    expect(await check(build(), declared)).toEqual(expected === OK ? { ok: true, type: declared } : refused(expected));
  });

  it("VID-01 accepts every allowed brand under its own extension", async () => {
    for (const brand of "isom,iso2,iso4,iso5,iso6,mp41,mp42,mp71,avc1,dash,M4V ,M4VP,3gp4,3gp5,XAVC".split(","))
      expect(await check(validVideo(brand), "mp4"), brand).toEqual({ ok: true, type: "mp4" });
  });

  it("DROP-13 accepts what every producer writes, and the chunked scan agrees with the whole scan at any window", async () => {
    for (const [name, build] of CLEAN) expect(await check(build(), "pdf"), name).toEqual({ ok: true, type: "pdf" });
    const objStm = deflateSync(enc.encode("<< /S /JavaScript >>"));
    const head = `%PDF-1.5\n${"0 0 obj << /F (pad) >> endobj\n".repeat(600)}5 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${objStm.length} >>\nstream\n`;
    const body = concat([enc.encode(head), objStm, enc.encode("\nendstream\nendobj\n%%EOF\n")]);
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
    const jpg = (w: number, h: number) => validJpeg("x", w, h);
    const forms = { jpg, png: validPng, gif: validGif, webp: validWebp };
    for (const [type, build] of Object.entries(forms) as [keyof typeof forms, (w: number, h: number) => Uint8Array][]) {
      expect(await check(build(10_001, 10_001), type), type).toEqual(refused("too_large"));
      expect(await check(build(8000, 6000), type), type).toEqual({ ok: true, type });
    }
    expect(await check(validPng(30_000, 30_000), "png")).toEqual(refused("too_large"));
  });
});

describe("the guest upload over HTTP", () => {
  it("DROP-01 DROP-02 DROP-16 every refusal (at create or at complete) leaves no object and keeps the claim, and a good file then lands", async () => {
    const { pid } = await guest();
    const before = await objects();
    const put = (bytes: Uint8Array, name: string) => stagePut(pid, bytes, { name });
    const refusals: [Uint8Array, string, string][] = [
      [concat([enc.encode("MZ"), new Uint8Array(400)]), "Talk.pdf", "bad_type"],
      [validDeck(), "Talk.pdf", "bad_type"],
      [pdfBody("<< /JavaScript 4 0 R >>"), "Talk.pdf", "macro_content"],
      [concat([validJpeg(), validDeck()]), "Photo.jpg", "bad_structure"],
      [validPng(10_001, 10_001), "Huge.png", "too_large"],
    ];
    for (const [bytes, name, refusal] of refusals) {
      const res = await put(bytes, name);
      expect([res.status, res.body.state, res.body.file?.refusal], name).toEqual([200, "refused", refusal]);
    }
    expect(await problem(await put(validPdf(), "Talk.exe"))).toEqual([415, "bad_type"]);
    // Over the size cap: refused at create, a PDF and an image alike.
    const big = new Uint8Array(26_214_401);
    for (const name of ["Big.pdf", "Big.jpg"])
      expect(await problem(await put(big, name)), name).toEqual([413, "too_large"]);
    expect(await objects()).toBe(before);
    const state = await api<{ state: string; staged: unknown[] }>("/api/pair/state", { auth: pid });
    expect(state.body).toMatchObject({ state: "claimed", staged: [] });
    const landed = [await put(validJpeg(), "IMG_1.jpg"), await put(validPng(8000, 6000), "Big.png")];
    expect(landed.map((r) => r.body.state)).toEqual(["ready", "ready"]);
  });

  it.each([
    ["a PDF", validPdf(), "Notes.pdf", "application/pdf", "inline", "pdf"],
    ["a JPEG holding HTML", validJpeg("<html><script>1</script></html>"), "Photo.jpg", "image/jpeg", "inline", "view"],
    ["an MP4", validVideo("isom", 3000), "Clip.mp4", "video/mp4", "inline", "view"],
    ["a MOV", validVideo("qt  ", 3000), "Clip.MOV", "video/mp4", "inline", "view"],
  ] as const)(
    "DROP-02 DROP-11 and VID-01 %s round-trips and is served as its detected type, nosniff",
    async (_label, bytes, name, type, disposition, link) => {
      const { links, sock } = await opened(bytes, name);
      const url = (links[link] as string).replace("ms-powerpoint:ofv|u|", "");
      const res = await fetchLink(url);
      const head = (h: string) => res.headers.get(h);
      const served = [res.status, head("Content-Type"), head("Content-Disposition"), head("X-Content-Type-Options")];
      expect(served).toEqual([200, type, disposition, "nosniff"]);
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
      expect(await lastRow()).toMatchObject({ bytes: bytes.length, deleted_at: null });
      sock.close();
    },
  );

  it("DROP-05 a file past the live-bytes budget is storage_full and lands once space is freed", async () => {
    const { pid } = await guest();
    const pdf = validPdf();
    // Fill the 5 GiB budget with one live row that has no object, leaving room for less than one file.
    await d1(
      "INSERT INTO guest_file (session_id, r2_key, bytes, type, sha256, name, created_at) VALUES ('fill-1', 'g/fill-1', ?, 'pdf', '', 'f.pdf', ?)",
      ...[5_368_709_120 - pdf.length + 1, Date.now()],
    );
    try {
      expect(await problem(await stagePut(pid, pdf))).toEqual([507, "storage_full"]);
      expect((await api<{ state: string }>("/api/pair/state", { auth: pid })).body.state).toBe("claimed");
    } finally {
      await d1("UPDATE guest_file SET deleted_at = ? WHERE session_id = 'fill-1'", Date.now());
    }
    const ok = await stagePut(pid, pdf);
    expect([ok.status, ok.body.state]).toEqual([200, "ready"]);
  });

  it("DROP-08 a hostile name is stored as text and the path keeps no markup", async () => {
    const { pid, sock } = await guest();
    const res = await stagePut(pid, validPdf(), { name: "<img src=x onerror=alert(1)>‮.pdf" });
    expect([res.status, res.body.state]).toEqual([200, "ready"]);
    const staged = (await api<{ staged: { name: string }[] }>("/api/pair/state", { auth: pid })).body.staged;
    expect(staged[0]?.name).not.toContain("‮");
    sock.send({ t: "open.click" });
    const open = await sock.waitFor((f) => f.t === "open");
    expect((open.links as { pdf: string }).pdf).toMatch(/\/f\/[A-Za-z0-9_-]{54}\/[A-Za-z0-9.-]+$/);
  });

  it("DROP-09 another session's credential, none and an ended session cannot stage; there is no list or read route", async () => {
    const one = await guest();
    const two = await guest();
    const forged = `${two.scr.ref}.${one.pid.split(".")[1]}`;
    expect(await problem(await stagePut(forged, validPdf()))).toEqual([401, "pairing_invalid"]);
    const anonymous = await api("/api/stage", { body: { name: "a.pdf", bytes: 1, fingerprint: await hex("x") } });
    expect(anonymous.status).toBe(401);
    expect((await api<{ state: string }>("/api/pair/state", { auth: two.pid })).body.state).toBe("claimed");
    expect((await stagePut(one.pid, validPdf())).body.state).toBe("ready");
    const key = String((await lastRow())?.r2_key);
    for (const path of ["/api/files", `/${key}`]) {
      expect([404, 405, 409], path).toContain((await api(path, { auth: one.pid, method: "GET" })).status);
    }
    expect((await fetchLink(`${ORIGIN}/f/${"A".repeat(54)}/Talk.pdf`)).status).toBe(404);
    await api("/api/cancel", { body: {}, auth: two.pid });
    expect([401, 410]).toContain((await stagePut(two.pid, validPdf())).status);
  });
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
  const keys = box(
    "keys",
    u32(0),
    u32(2),
    key("com.apple.quicktime.make"),
    key("com.apple.quicktime.location.ISO6709"),
  );
  const iphone = () =>
    box("moov", mvhd, box("meta", hdlr(), keys, box("ilst", item(1, "Apple"), item(2, ISO))), box("udta", xyz(ISO)));
  const android = () => box("moov", mvhd, box("udta", xyz("+37.3861-122.0839/")));
  const mdat = box("mdat", text("frame-bytes +51.5074 are media"));
  const mov = (moov: Uint8Array) => cat(box("ftyp", text("qt  "), u32(0), text("qt  ")), mdat, moov);
  const mp4 = (moov: Uint8Array) => cat(box("ftyp", text("isom"), u32(0), text("isom")), moov, mdat);
  const fileOf = (bytes: Uint8Array, name = "a.mp4") => new File([bytes as Uint8Array<ArrayBuffer>], name);
  const find = (hay: Uint8Array, needle: string) => String.fromCharCode(...hay).includes(needle);
  const trak = (...kids: Uint8Array[]) => box("trak", box("tkhd", new Array(20).fill(1)), ...kids);
  const timed = (entry: Uint8Array) => trak(box("mdia", box("minf", box("stbl", box("stsd", u32(0), u32(1), entry)))));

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
    ["a gps box", box("moov", mvhd, box("gps ", new Array(16).fill(1)))],
    ["an XMP_ box", box("moov", mvhd, box("udta", box("XMP_", text("<x:xmpmeta/>"))))],
  ])("VID-04 refuses %s", async (_label, moov) => {
    expect(await stripLocation(fileOf(mp4(moov)))).toEqual({ ok: false });
  });
});

describe("SRC-05 the Graph listing", () => {
  it("SRC-05 lists decks and PDFs newest first and never a .pptm, other type or folder", async () => {
    const fetch = async () => Response.json(children);
    const source = new GraphFileSource({ fetch, downloadHosts: ["*.sharepoint.com"] });
    const ctx = { mode: "live", userId: "u1", folderId: null, accessToken: async () => ({ ok: true, token: "t" }) };
    const res = await source.listRecent(ctx as never, 5);
    const names = ["Handout.PDF", "Lecture 4.pptx", "Seminar.pptx", "Old lecture.pptx"];
    expect(res.ok && res.files.map((f) => f.name)).toEqual(names);
    expect(res).not.toHaveProperty("folders");
    expect(res.ok && res.files.some((f) => "folderId" in f)).toBe(false);
  });
});

// The library multipart pipeline, over HTTP in proxy mode (the mode the Worker is wired with).
type Created = { uploadId: string; fileId: string; parts: number; partBytes: number; done: number[]; code?: string };
type Finished = { state: string; file: { id: string; status: string } };
const create = async (sid: string, name: string, bytes: number, seed: string) =>
  api<Created>("/api/uploads", { body: { name, bytes, fingerprint: await hex(seed) }, ...cookie(sid) });
const send = async (sid: string, id: string, n: number, bytes: Uint8Array) => {
  const headers = { Origin: ORIGIN, ...cookie(sid).headers, "Content-Type": "application/octet-stream" };
  const res = await exports.default.fetch(
    new Request(`${ORIGIN}/api/uploads/${id}/parts/${n}`, { method: "PUT", headers, body: bytes }),
  );
  await res.text();
  return res.status;
};
const finish = (sid: string, id: string) => api<Finished>(`/api/uploads/${id}/complete`, { body: {}, ...cookie(sid) });
const counters = async (id: string) =>
  (await d1("SELECT used_bytes AS used, reserved_bytes AS reserved FROM app_user WHERE id = ?", id))[0];
/** A small valid MP4: the cheapest file the library takes. */
const clip = (n = 64) => validVideo("isom", n);
/** A fresh member with one library upload of `bytes` created under `name`. */
async function started(name: string, bytes: Uint8Array = clip()) {
  const m = await member();
  const made = await create(m.sid, name, bytes.length, `${name}-${m.id}`);
  return { m, bytes, made, id: made.body.uploadId };
}

describe("library uploads", () => {
  it("UP-03 another member's upload id is the same 404 as an unknown one on every id route; a wrong Origin is 403", async () => {
    const { m: owner, bytes, made, id } = await started("a.mp4");
    const other = await member();
    expect(made.status).toBe(201);
    for (const [method, path, body] of [
      ["POST", "urls", { parts: [1] }],
      ["POST", "parts/1/done", { etag: "a".repeat(32), bytes: 64 }],
      ["POST", "complete", {}],
      ["GET", "", undefined],
      ["DELETE", "", undefined],
    ] as const) {
      const hit = (k: string) =>
        api(`/api/uploads/${k}${path ? `/${path}` : ""}`, { method, ...(body ? { body } : {}), ...cookie(other.sid) });
      const [foreign, missing] = [await hit(id), await hit("0".repeat(id.length))];
      expect([foreign.status, foreign.body], `${method} ${path}`).toEqual([404, missing.body]);
    }
    expect(await send(other.sid, id, 1, bytes)).toBe(404);
    for (const method of ["PUT", "DELETE"]) {
      const path = `/api/uploads/${id}${method === "PUT" ? "/parts/1" : ""}`;
      const res = await api(path, { method, origin: "https://evil.example", ...cookie(owner.sid) });
      expect([method, res.status]).toEqual([method, 403]);
    }
    expect((await counters(owner.id))?.reserved).toBe(bytes.length);
  });

  it("UP-02 a part of the wrong length is refused; a size over the cap is too_large before any write", async () => {
    const { m, bytes, id } = await started("p.mp4");
    expect([await send(m.sid, id, 1, bytes.subarray(1)), await send(m.sid, id, 9, bytes)]).toEqual([400, 400]);
    expect(await d1("SELECT n FROM upload_part WHERE upload_id = ?", id)).toEqual([]);
    const over = await create(m.sid, "huge.mp4", 524_288_001, `up2o-${m.id}`);
    expect([over.status, over.body.code]).toEqual([413, "too_large"]);
    expect((await d1("SELECT count(*) AS n FROM upload WHERE user_id = ?", m.id))[0]?.n).toBe(1);
  });

  it("UP-04 DELETE cancels, returns the reservation and repeats as a no-op; the part route then answers 410", async () => {
    const { m, bytes, id } = await started("gone.mp4");
    expect((await counters(m.id))?.reserved).toBe(bytes.length);
    for (const _ of [1, 2])
      expect((await api(`/api/uploads/${id}`, { method: "DELETE", ...cookie(m.sid) })).status).toBe(204);
    expect(await counters(m.id)).toEqual({ used: 0, reserved: 0 });
    expect(await send(m.sid, id, 1, bytes)).toBe(410);
  });

  it("UP-05 a name that declares a type the bytes are not is refused and costs no quota; an unknown extension is refused at create", async () => {
    const { m, bytes, id } = await started("deck.pptx", enc.encode("MZ not a deck at all"));
    expect(await send(m.sid, id, 1, bytes)).toBe(200);
    expect((await finish(m.sid, id)).body).toMatchObject({ state: "refused", file: { status: "refused" } });
    expect(await counters(m.id)).toEqual({ used: 0, reserved: 0 });
    expect((await create(m.sid, "run.exe", 20, `up5b-${m.id}`)).body.code).toBe("bad_type");
  });

  it("UP-08 proxy mode takes no part list, no confirmation and no last part on complete, and changes nothing", async () => {
    const { m, bytes, id } = await started("r.mp4");
    const post = async (path: string, body: object) =>
      (await api(`/api/uploads/${id}/${path}`, { body, ...cookie(m.sid) })).status;
    expect(await post("complete", { parts: [{ n: 1, etag: "a".repeat(32) }] })).toBe(400);
    expect(await post("complete", { n: 1, etag: "zz", bytes: 64 })).toBe(400);
    expect(await post("parts/1/done", { etag: "a".repeat(32), bytes: 64 })).toBe(400);
    expect((await counters(m.id))?.reserved).toBe(bytes.length);
  });

  it("UP-02 and UP-13 a small file creates, stores, completes ready with its SHA-256 and the CRC-32 of the stored bytes", async () => {
    const { m, bytes, made, id } = await started("clip.mp4");
    expect(made.body).toMatchObject({ parts: 1, partBytes: 16_777_216, done: [] });
    expect(await send(m.sid, id, 1, bytes)).toBe(200);
    const done = await finish(m.sid, id);
    expect(done.body).toMatchObject({ state: "ready", file: { id: made.body.fileId, status: "ready" } });
    expect(await counters(m.id)).toEqual({ used: bytes.length, reserved: 0 });
    const [file] = await d1("SELECT status, ext, sha256, crc32 FROM library_file WHERE id = ?", made.body.fileId);
    expect(file).toMatchObject({ status: "ready", ext: "mp4", crc32: crc32(bytes), sha256: await hex(bytes) });
  });

  it("LIB-02 race: twelve 500 MiB creates against a 5 GiB quota admit exactly ten", async () => {
    const m = await member();
    const size = 524_288_000;
    const replies = await Promise.all(
      Array.from({ length: 12 }, (_, i) => create(m.sid, `race${i}.mp4`, size, `race-${m.id}-${i}`)),
    );
    expect(replies.filter((r) => r.status === 201)).toHaveLength(10);
    const refused = replies.filter((r) => r.status !== 201).map((r) => r.body.code);
    expect(refused).toEqual(["quota_exceeded", "quota_exceeded"]);
    expect(await counters(m.id)).toEqual({ used: 0, reserved: 10 * size });
  });

  it("LIB-06 a rename keeps the extension and refuses what the name rule refuses", async () => {
    const m = await member();
    const id = `r-${m.id}`;
    await d1(
      "INSERT INTO library_file (id, user_id, name, ext, bytes, version, r2_key, status, created_at, updated_at, crc32) VALUES (?, ?, 'a.pptx', 'pptx', 100, 1, ?, 'ready', 1, 1, 0)",
      ...[id, m.id, `u/${m.id}/${id}/v1/orig`],
    );
    const patch = (body: object) => api(`/api/library/${id}`, { method: "PATCH", body, ...cookie(m.sid) });
    const ok = await patch({ name: "Lecture 5" });
    expect([ok.status, ok.body.name]).toEqual([200, "Lecture 5.pptx"]);
    for (const body of [{ name: "a/b" }, { name: "‮.pptx" }, { name: "x", selected: true }])
      expect((await patch(body)).status, JSON.stringify(body)).toBe(400);
  });
});

const BUSY_B = {
  ok: false,
  reason: "cap_hit",
  meter: "r2_class_b",
  period: "month",
  scope: "all",
  retryAfterSeconds: 7,
};
/** The pipeline's deps over the real bindings, with a clock and a spend client the case may bend. */
async function pipeline(over: { direct?: boolean; now?: () => number; refuseB?: () => boolean } = {}): Promise<Deps> {
  const parsed = parseConfig(env as never);
  if (!parsed.ok) throw new Error(parsed.problems.join());
  const d = await uploadDepsFor(env, parsed.config);
  const charge = async (cls: "A" | "B", n: number) =>
    over.refuseB?.() && cls === "B" ? BUSY_B : d.spend.charge(cls, n);
  const spend = Object.create(d.spend, { charge: { value: charge } });
  const url = (key: string, n: number, bytes: number) => `https://r2.example/${key}?partNumber=${n}&len=${bytes}`;
  const presigner: Presigner = { part: async (row, n, bytes) => ({ url: url(row.r2Key, n, bytes), expiresAt: 1 }) };
  const library = { ...d.config.library, uploadMode: "direct" as const, partBytes: 5_242_880 };
  return {
    ...d,
    spend,
    ...(over.now ? { now: over.now } : {}),
    ...(over.direct ? { presigner, config: { ...d.config, library } } : {}),
  };
}
const createIn = async (d: Deps, userId: string, bytes: number, seed: string) => {
  const made = await createLibrary(d, userId, { name: "a.mp4", bytes, fingerprint: await hex(seed), idemKey: null });
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  return { answer: made.value.answer, row: (await store.get(d.db, made.value.answer.uploadId)) as store.UploadRow };
};

describe("the pipeline below the routes", () => {
  it("UP-01 a direct URL names one part of one key, is minted for a pending part only, three per part", async () => {
    const m = await member();
    const d = await pipeline({ direct: true });
    const { answer, row } = await createIn(d, m.id, 11 * MIB, m.id);
    expect(answer.mode).toBe("direct");
    expect(answer.urls.map((u) => u.n)).toEqual([1, 2, 3]);
    for (const u of answer.urls) expect(u.url).toContain(`${row.r2Key}?partNumber=${u.n}&len=`);
    await store.recordPart(d.db, row.id, 2, "e".repeat(32), 5 * MIB, Date.now());
    const wanted = await urlsFor(d, row, [1, 2]);
    expect(wanted.ok && wanted.value.map((u) => u.n)).toEqual([1]);
    expect(await urlsFor(d, row, [4])).toMatchObject({ ok: false, error: "bad_request" });
    // Create minted three, the batch above one more; the budget is three per part.
    for (let minted = 4; minted < 9; minted++) expect(await urlsFor(d, row, [1])).toMatchObject({ ok: true });
    expect(await urlsFor(d, row, [1])).toMatchObject({ ok: false, error: "rate_limited" });
    await abortLibrary(d, row);
    const gone = (await store.get(d.db, row.id)) as store.UploadRow;
    expect(await urlsFor(d, gone, [1])).toMatchObject({ ok: false, error: "upload_gone" });
  });

  it("UP-12 an unsettled check stays checking, the sweep re-checks past the claim window, and past a day refuses it", async () => {
    const clock = { now: Date.now() };
    let refuse = true;
    const d = await pipeline({ now: () => clock.now, refuseB: () => refuse });
    const m = await member();
    const bytes = clip();
    const settle = async (seed: string) => {
      const { row } = await createIn(d, m.id, bytes.length, seed);
      await env.LIBRARY.put(row.r2Key, bytes);
      const body = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream();
      const part = await d.mp.part(row.r2Key, row.r2UploadId, 1, body, bytes.length);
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
  const ctx = (profile = PROFILES.full) => ({ jobId: JOB, ext: "pptx", profile });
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
    const image = "registry.example/converter@sha256:abc";
    const vars = { BLOOP_MAX_INPUT: "1" };
    expect(starts).toEqual([
      { image, instance: "standard-2", enableInternet: false, env: vars, labels: { app: "bloop-converter" } },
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
      ...[fileId, m.id, "a".repeat(64), key],
    );
    const target = { kind: "library", userId: m.id } as const;
    const start = { ownerKind: "library", fileId, version: 1, profile: "full", scope: m.id, target } as const;
    expect(await startConversion(convertDepsFor(env), start)).toEqual({ state: "queued" });
    const conv = converterStub(env, fileId, 1);
    expect(await conv.cancel("other")).toBe("wrong_run");
    // Alarms run until the run is done; the deadline is real time, not a count.
    const done = async () => {
      await runDurableObjectAlarm(conv);
      expect(await readRun(dbOf(env.DB), fileId, 1, "library")).toMatchObject({ status: "done", attempts: 2 });
    };
    await vi.waitFor(done, { timeout: 10_000, interval: 1 });
  });

  it("CONV-04 a manifest that is not ours, has an extra, missing or duplicate file, or too much is refused", async () => {
    const { manifest } = await stub();
    const demo = await stub(2, PROFILES.demo);
    const files = (...more: Record<string, unknown>[]) => ({ ...manifest, files: [...manifest.files, ...more] });
    const swell = (path: string, size: number) => ({
      ...demo.manifest,
      files: demo.manifest.files.map((f) => (f.path === path ? { ...f, size } : f)),
    });
    const evil = { path: "evil.html", size: 1, sha256: "a".repeat(64), type: "text/html" };
    const missing = { ...manifest, files: manifest.files.filter((f) => f.path !== "s/2/1920.webp") };
    expect(checkManifest(manifest, ctx())).toMatchObject({ ok: true });
    for (const [bad, profile, reason] of [
      [{ ...manifest, jobId: "other" }, PROFILES.full, "job_id"],
      [files(manifest.files[0] as never), PROFILES.full, "duplicate_path"],
      [files(evil), PROFILES.full, "path_grammar"],
      [missing, PROFILES.full, "path_set"],
      [swell("s/1/1920.webp", 41 * MIB), PROFILES.demo, "file_cap"],
      [swell("doc.pdf", 201 * MIB), PROFILES.demo, "total_cap"],
    ] as const)
      expect(checkManifest(bad as typeof manifest, ctx(profile)), reason).toMatchObject({ ok: false, reason });
    expect(["s/0/1920.webp", "../x", "S/1/1920.webp", "m/0.mp4 "].map(parsePath)).toEqual([null, null, null, null]);
  });

  // CONV-04 the converter's doc.pdf is served inline: it passes the upload scanner at ingest, however it is chunked.
  it("CONV-04 doc.pdf with active content is refused at ingest, a clean one passes", async () => {
    const objStm = deflateSync(enc.encode("<< /S /JavaScript >>"));
    const hidden = concat([
      enc.encode(
        `%PDF-1.5\n5 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${objStm.length} >>\nstream\n`,
      ),
      objStm,
      enc.encode("\nendstream\nendobj\n%%EOF\n"),
    ]);
    const through = async (bytes: Uint8Array, chunk: number) => {
      const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("");
      const source = new ReadableStream<Uint8Array>({
        start(c) {
          for (let at = 0; at < bytes.length; at += chunk) c.enqueue(bytes.slice(at, at + chunk));
          c.close();
        },
      });
      return new Response(source.pipeThrough(pieceGuard("doc.pdf", { size: bytes.length, sha256 }))).arrayBuffer();
    };
    const clean = pdfBody("1 0 obj << /Type /Catalog >> endobj");
    for (const chunk of [3, 1000]) {
      expect((await through(clean, chunk)).byteLength).toBe(clean.length);
      await expect(through(pdfBody("1 0 obj << /S /J#61vaScript >> endobj"), chunk)).rejects.toBeDefined();
      await expect(through(hidden, chunk)).rejects.toBeDefined();
    }
  });

  // The guard refuses in its flush, after every byte is written; a local R2 keeps the object of a put that then rejected.
  // The run drops the group's keys, so the PDF is not in the bundle and the slides still publish.
  it("CONV-04 a doc.pdf with active content is dropped from the run, the slides still publish", async () => {
    const m = await member();
    const fileId = `f${crypto.randomUUID().slice(0, 12)}`;
    const key = `u/${m.id}/${fileId}/v1/orig`;
    await env.LIBRARY.put(key, "BLOOP-STUB:active_pdf".padEnd(1000));
    await d1(
      "INSERT INTO library_file (id, user_id, name, ext, bytes, sha256, version, r2_key, status, created_at, updated_at, crc32) VALUES (?, ?, 'a.pptx', 'pptx', 1000, ?, 1, ?, 'ready', 0, 0, 0)",
      ...[fileId, m.id, "a".repeat(64), key],
    );
    const target = { kind: "library", userId: m.id } as const;
    const start = { ownerKind: "library", fileId, version: 1, profile: "full", scope: m.id, target } as const;
    expect(await startConversion(convertDepsFor(env), start)).toEqual({ state: "queued" });
    const conv = converterStub(env, fileId, 1);
    const done = async () => {
      await runDurableObjectAlarm(conv);
      expect(await readRun(dbOf(env.DB), fileId, 1, "library")).toMatchObject({ status: "done" });
    };
    await vi.waitFor(done, { timeout: 10_000, interval: 1 });
    const stored = (await env.LIBRARY.list({ prefix: `u/${m.id}/${fileId}/v1/d/` })).objects.map((o) => o.key);
    expect(stored.some((k) => k.endsWith("/d/slides.json"))).toBe(true);
    expect(stored.some((k) => k.endsWith("/d/doc.pdf"))).toBe(false);
  });

  // ANIM-08 ANIM-09: a legacy deck's kept pptx is one optional group of the manifest, stored beside the page images.
  it("ANIM-08 the deck group is optional, only a ppt, pps or odp's manifest may carry it, and its file is capped", async () => {
    const timing = [{ hidden: false, clicks: 1, auto: false, triggers: false }];
    const sha = "b".repeat(64);
    const legacy = (await buildStubOutputs(JOB, "ppt", PROFILES.full, sha, { pages: 1, timing, deck: true })).manifest;
    const plain = (await buildStubOutputs(JOB, "ppt", PROFILES.full, sha, { pages: 1, timing })).manifest;
    const as = (ext: string, m: typeof legacy) => checkManifest(m, { jobId: JOB, ext, profile: PROFILES.full });
    const withDeck = as("ppt", legacy);
    expect(withDeck.ok && withDeck.checked.passed.has("deck")).toBe(true);
    expect(as("ppt", plain)).toMatchObject({ ok: true });
    expect(as("pptx", legacy)).toMatchObject({ ok: false, reason: "groups" });
    const failed = { ...legacy, groups: { ...legacy.groups, deck: { ok: false, error: "output_invalid" } } };
    const unlisted = { ...legacy, files: legacy.files.filter((f) => f.path !== "deck.pptx") };
    const huge = {
      ...legacy,
      files: legacy.files.map((f) => (f.path === "deck.pptx" ? { ...f, size: 100 * MIB + 1 } : f)),
    };
    expect(as("ppt", failed)).toMatchObject({ ok: false, reason: "path_set" });
    expect(as("ppt", unlisted)).toMatchObject({ ok: false, reason: "path_set" });
    expect(as("ppt", huge)).toMatchObject({ ok: false, reason: "file_cap" });
    expect(parsePath("deck.pptx")).toEqual({ type: "deck" });
  });

  const guarded = async (path: string, bytes: Uint8Array) =>
    new Response(
      new Blob([bytes as Uint8Array<ArrayBuffer>])
        .stream()
        .pipeThrough(pieceGuard(path, { size: bytes.length, sha256: await sha256Hex(bytes) })),
    ).arrayBuffer();

  it("ANIM-08 a stored deck.pptx must start as a zip", async () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    expect((await guarded("deck.pptx", zip)).byteLength).toBe(zip.length);
    await expect(guarded("deck.pptx", enc.encode("%PDF-1.7 not a zip"))).rejects.toBeDefined();
  });

  it("CONV-04 an image's 4K rendition is optional and may be 3840 wide; the 1920 may not", async () => {
    const { manifest, files } = await buildStubOutputs(JOB, "heic", PROFILES.full, "b".repeat(64), { pages: 0 });
    const as = (m: typeof manifest) => checkManifest(m, { jobId: JOB, ext: "heic", profile: PROFILES.full });
    const narrow = { ...manifest, files: manifest.files.filter((f) => f.path !== "i/3840.jpg") };
    expect([as(manifest).ok, as(narrow).ok]).toEqual([true, true]);
    const big = files.get("i/3840.jpg") as Uint8Array;
    expect((await guarded("i/3840.jpg", big)).byteLength).toBe(big.length);
    await expect(guarded("i/1920.jpg", big)).rejects.toBeDefined();
  });

  describe("META-02 what a picture's meta.json may say about it", () => {
    const base = { v: 1, sha256: "b".repeat(64), kind: "image", image: { w: 1920, h: 1080 } };
    const read = (over: Record<string, unknown>, kind: "image" | "video" = "image") =>
      checkMeta(new TextEncoder().encode(JSON.stringify({ ...base, kind, ...over })), { kind });
    const good = {
      w: 4032,
      h: 3024,
      camera: "Apple iPhone 15 Pro",
      lens: "Back Camera",
      taken: "2026-11-24T14:41:05",
      fnum: 1.8,
      shutter: "1/120",
      iso: 64,
      software: "iOS 18.1",
      colorSpace: "RGB",
      profile: "sRGB",
    };
    const clip = { w: 1280, h: 720, durationMs: 1500, codec: "H.264", fps: 29.97, audio: "AAC, stereo, 48 kHz" };
    const readClip = (video: Record<string, unknown>) => read({ image: undefined, video }, "video");

    it("takes the fixed fields and nothing else", () => {
      expect(read({ info: good }).info).toEqual(good);
      expect(readClip(clip).video).toEqual(clip);
    });

    it.each([
      ["a frame rate over the cap", { fps: 1001 }],
      ["a control character in the audio", { audio: "AAC\u0007" }],
      ["a field outside the list", { bitrate: "8 Mbit/s" }],
    ])("refuses on a video %s", (_, extra) => {
      expect(() => readClip({ ...clip, ...extra })).toThrow();
    });

    it.each([
      ["a position", { ...good, gps: { lat: 51.5, lon: -0.1 } }],
      ["a latitude key", { ...good, GPSLatitude: "51/1 30/1 0/1" }],
      ["a place name", { ...good, location: "London" }],
      ["a camera over 100 characters", { ...good, camera: "x".repeat(101) }],
      ["an empty lens", { ...good, lens: "" }],
      ["a control character", { ...good, camera: "a\u0007b" }],
      ["a moment with a zone or no time", { ...good, taken: "2026-11-24T14:41:05Z" }],
      ["a bidi override", { ...good, lens: "a‮b" }],
      ["a zero-width space", { ...good, camera: "a​b" }],
      ["a side over a million", { w: 1_000_001, h: 1 }],
      ["a negative length", { durationMs: -1 }],
      ["a shutter that is not a fraction or seconds", { ...good, shutter: "fast" }],
      ["an f-number over 100", { ...good, fnum: 101 }],
      ["an ISO over the cap", { ...good, iso: 10_000_001 }],
      ["a format character in a new text field", { ...good, software: "a‮b" }],
    ])("refuses %s", (_, info) => {
      expect(() => read({ info })).toThrow();
    });

    it("refuses info on a video", () => {
      expect(() =>
        read({ info: good, image: undefined, video: { w: 1280, h: 720, durationMs: 1500 } }, "video"),
      ).toThrow();
    });
  });

  it("META-02 a converted picture stores its info and a video its length beside the row, and the tree answer carries both", async () => {
    const stored = async (ext: string) => {
      const m = await member();
      const fileId = `f${crypto.randomUUID().slice(0, 12)}`;
      const key = `u/${m.id}/${fileId}/v1/orig`;
      await env.LIBRARY.put(key, "x".repeat(50));
      await d1(
        "INSERT INTO library_file (id, user_id, name, ext, bytes, sha256, version, r2_key, status, created_at, updated_at, crc32) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'ready', 0, 0, 0)",
        ...[fileId, m.id, `a.${ext}`, ext, 50, "a".repeat(64), key],
      );
      const target = { kind: "library", userId: m.id } as const;
      const start = { ownerKind: "library", fileId, version: 1, profile: "full", scope: m.id, target } as const;
      expect(await startConversion(convertDepsFor(env), start)).toEqual({ state: "queued" });
      await vi.waitFor(
        async () => {
          await runDurableObjectAlarm(converterStub(env, fileId, 1));
          expect(await readRun(dbOf(env.DB), fileId, 1, "library")).toMatchObject({ status: "done" });
        },
        { timeout: 10_000, interval: 1 },
      );
      return (await fileRow(dbOf(env.DB), m.id, fileId))?.derived.info;
    };
    expect(await stored("heic")).toEqual({
      w: 4032,
      h: 3024,
      camera: "Stub Camera",
      taken: "2026-01-02T03:04:05",
      fnum: 1.8,
      shutter: "1/120",
      iso: 64,
      software: "Stub Editor 1.0",
      colorSpace: "RGB",
      profile: "sRGB",
    });
    expect(await stored("mp4")).toEqual({
      w: 1280,
      h: 720,
      durationMs: 1500,
      codec: "H.264",
      fps: 30,
      audio: "AAC, stereo, 48 kHz",
    });
  });

  // A conversion that read the deck's click groups: the timing reaches the stored slides.json, and a ppt, pps or odp
  // also stores its pptx under the version's own prefix, so a purge and an expiry remove it with the pages (ANIM-10).
  it.each([
    ["ppt", true],
    ["pptx", false],
  ])("ANIM-09 a .%s with timing stores it in slides.json, and its own deck.pptx only when %s", async (ext, stored) => {
    const m = await member();
    const fileId = `f${crypto.randomUUID().slice(0, 12)}`;
    const key = `u/${m.id}/${fileId}/v1/orig`;
    const timing = [
      { hidden: false, clicks: 2, auto: false, triggers: false },
      { hidden: true, clicks: 0, auto: false, triggers: false },
      { hidden: false, clicks: 0, auto: true, triggers: false },
    ];
    const body = `${"x".repeat(50)}BLOOP-STUB-TIMING:${JSON.stringify(timing)}`;
    await env.LIBRARY.put(key, body);
    await d1(
      "INSERT INTO library_file (id, user_id, name, ext, bytes, sha256, version, r2_key, status, created_at, updated_at, crc32) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'ready', 0, 0, 0)",
      ...[fileId, m.id, `a.${ext}`, ext, body.length, "a".repeat(64), key],
    );
    const target = { kind: "library", userId: m.id } as const;
    const start = { ownerKind: "library", fileId, version: 1, profile: "full", scope: m.id, target } as const;
    expect(await startConversion(convertDepsFor(env), start)).toEqual({ state: "queued" });
    const conv = converterStub(env, fileId, 1);
    const done = async () => {
      await runDurableObjectAlarm(conv);
      expect(await readRun(dbOf(env.DB), fileId, 1, "library")).toMatchObject({ status: "done", has_motion: 1 });
    };
    await vi.waitFor(done, { timeout: 10_000, interval: 1 });
    const prefix = `u/${m.id}/${fileId}/v1/d/`;
    const keys = (await env.LIBRARY.list({ prefix })).objects.map((o) => o.key);
    expect(keys.includes(`${prefix}deck.pptx`)).toBe(stored);
    const slides = await (await env.LIBRARY.get(`${prefix}slides.json`))?.json();
    expect(slides).toMatchObject({ motion: true, rendered: 2, timing });
  });

  it("CONV-10 bundle keys sit under d/, notes only under n/, and every other name is refused", async () => {
    const prefix = "u/u1/f1/v1";
    expect(outputKey(prefix, "slides.json")).toBe("u/u1/f1/v1/d/slides.json");
    expect(outputKey(prefix, "s/1/480.webp")).toBe("u/u1/f1/v1/d/s/1/480.webp");
    expect(outputKey(prefix, "notes.json")).toBe("u/u1/f1/v1/n/notes.json");
    for (const rel of ["../x", "/slides.json", "s/2/1920.webp", "meta.json", "d/slides.json", "S/1920.pack", "x.html"])
      expect(() => outputKey(prefix, rel), rel).toThrow(RangeError);
    const stored = [...storedPaths("slides", [1920, 480]), ...storedPaths("notes", [])];
    const list = bundleAllowlist({ files: stored.map((path) => ({ path })) });
    expect(list).toContain("slides.json");
    expect(list.includes("notes.json")).toBe(false);
    for (const path of list) expect(() => outputKey("p", path), path).not.toThrow();
  });
});
