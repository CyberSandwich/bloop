// The PDF name scan reads names, not stream data: image and font bytes hold refused names by chance. Project `node`.
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { pdfScan } from "../src/worker/convert/outputs.ts";
import { scanPdf, scanPdfChunks } from "../src/worker/seams/guest-drop/pdf-scan.ts";

const enc = new TextEncoder();
const join = (...parts: (Uint8Array | string)[]) => {
  const bytes = parts.map((p) => (typeof p === "string" ? enc.encode(p) : p));
  const out = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of bytes) {
    out.set(b, at);
    at += b.length;
  }
  return out;
};
/** Bytes of a DCT stream that spell every refused two-letter name, with and without a delimiter after it. */
const imageBytes = (size: number, seed = 1) => {
  const out = new Uint8Array(size);
  let x = seed;
  for (let i = 0; i < size; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 0xff;
  }
  const planted = enc.encode("/JS /EF /RF/JS(/EF>/RF /JavaScript /Launch ");
  for (let at = 0; at + planted.length < size; at += 4096 + 7) out.set(planted, at);
  return out;
};
const image = (data: Uint8Array) =>
  join(
    `%PDF-1.7\n1 0 obj\n<< /Length ${data.length} /Filter /DCTDecode >>\nstream\n`,
    data,
    "\nendstream\nendobj\n%%EOF\n",
  );
const chunked = (bytes: Uint8Array, size: number) => {
  let at = 0;
  return () => {
    const chunk = at >= bytes.length ? null : bytes.slice(at, at + size);
    at += size;
    return Promise.resolve(chunk);
  };
};

describe("CONV-04 doc.pdf reaches the scanner in whole windows", () => {
  const MIB = 1024 * 1024;
  const sizes = async (total: number, chunk: number) => {
    const seen: number[] = [];
    const scan = pdfScan("doc.pdf", async (next) => {
      for (let c = await next(); c !== null; c = await next()) seen.push(c.length);
      return { ok: true };
    });
    for (let sent = 0; sent < total; sent += chunk) await scan.feed(new Uint8Array(Math.min(chunk, total - sent)));
    await scan.verdict();
    return seen;
  };

  it("hands over 8 MiB windows and the remainder, not the fetch's 16 KiB chunks", async () => {
    expect(await sizes(20 * MIB + 5, 16 * 1024)).toEqual([8 * MIB, 8 * MIB, 4 * MIB + 5]);
  });

  it("does not hang, and refuses, when the scanner itself fails", async () => {
    const scan = pdfScan("doc.pdf", async () => {
      throw new Error("boom");
    });
    await scan.feed(new Uint8Array(9 * MIB));
    await scan.feed(new Uint8Array(9 * MIB));
    await expect(scan.verdict()).rejects.toMatchObject({ reason: "pdf_active_content" });
  });
});

describe("DROP-13 the PDF scan reads names, not stream data", () => {
  it.each([1, 4093, 1 << 20])("names inside an image stream are data, whatever the chunk size (%i)", async (size) => {
    expect(await scanPdfChunks(chunked(image(imageBytes(30_000)), size))).toEqual({ ok: true });
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])(
    "seeded random image body %i, 10 MiB with planted names, passes",
    async (seed) => {
      expect(await scanPdf(image(imageBytes(10 * 1024 * 1024, seed)))).toEqual({ ok: true });
    },
  );

  it("a 60 MiB image body passes", async () => {
    expect(await scanPdf(image(imageBytes(60 * 1024 * 1024, 11)))).toEqual({ ok: true });
  });

  const action = "5 0 obj\n<< /S /JavaScript >>\nendobj\n";
  it.each([
    ["a dictionary after the stream", "", action],
    ["a dictionary before the stream", action, ""],
  ])("%s is still read", async (_name, head, tail) => {
    const pdf = join(head, "1 0 obj\n<< /Length 5 >>\nstream\nhello\nendstream\nendobj\n", tail, "%%EOF\n");
    expect(await scanPdf(join("%PDF-1.7\n", pdf))).toMatchObject({ ok: false, found: ["JavaScript"] });
  });

  it("a name inside an object stream is still read", async () => {
    const inner = deflateSync(enc.encode("<< /S /JavaScript >>"));
    const pdf = join(
      `%PDF-1.5\n5 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${inner.length} >>\nstream\n`,
      inner,
      "\nendstream\nendobj\n%%EOF\n",
    );
    expect(await scanPdf(pdf)).toMatchObject({ ok: false, found: ["JavaScript"] });
  });

  // A reader takes a stream's length from /Length, so an object can start inside what `endstream` search calls data.
  const inner = deflateSync(enc.encode("<< /S /JavaScript >>"));
  const hiddenObjStm = join(
    `7 0 obj%x\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${inner.length} >>\nstream\n`,
    inner,
    "\nendstream\n",
  );
  const inStream = (hidden: Uint8Array | string) =>
    join("%PDF-1.7\n3 0 obj\n<< /Length 5 >>\nstream\nhello\n", hidden, "endstream\nendobj\n%%EOF\n");
  const hostile: [string, Uint8Array][] = [
    ["a dictionary object", inStream("7 0 obj\n<< /S /JavaScript >>\nendobj\n")],
    ["an array object", inStream("7 0 obj\n[ << /S /JavaScript >> ]\nendobj\n")],
    ["an object whose header ends in a comment", inStream("7 0 obj%x\n<< /S /JavaScript /JS (x) >>\n")],
    ["an object 65 spaces from its dictionary", inStream(`7 0 obj${" ".repeat(65)}<< /S /JavaScript >>\n`)],
    ["an object whose number and generation hold a comment", inStream("7 %x\n0 obj << /S /JavaScript >>\n")],
    ["an object stream", inStream(hiddenObjStm)],
    [
      "a stream word inside a dictionary",
      join(
        "%PDF-1.7\n1 0 obj\n<< /OpenAction << /X stream\n/S /JavaScript /JS (x) /Y endstream >> >>\nendobj\n%%EOF\n",
      ),
    ],
    ["an object 1100 spaces after its number", inStream(`7${" ".repeat(1100)}0 obj%x\n<< /S /JavaScript >>\n`)],
    ["an object 1100 spaces after its generation", inStream(`7 0${" ".repeat(1100)}obj%x\n<< /S /JavaScript >>\n`)],
    ["an object with two comments in its gap", inStream("7 %a\n%b\n0 obj%x\n<< /S /JavaScript >>\n")],
    [
      "an object with five comments in its gaps",
      inStream(`7 ${"%c\n".repeat(5)}0 ${"%d\n".repeat(5)}obj%x\n<< /S /JavaScript >>\n`),
    ],
    [
      "an object with a 600-byte comment in its gap",
      inStream(`7 %${"a".repeat(600)}\n0 obj%x\n<< /S /JavaScript >>\n`),
    ],
    ["a trailer carrying /Encrypt", inStream("trailer\n<< /Size 9 /Encrypt << /Filter /Standard >> >>\n")],
    ["an object with a six-digit generation", inStream("7 000000 obj%x\n<< /S /JavaScript >>\n")],
    ["an object with a signed generation", inStream("7 +0 obj%x\n<< /S /JavaScript >>\n")],
    ["an object with a negative generation", inStream("7 -0 obj%x\n<< /S /JavaScript >>\n")],
    ["an object with a real generation", inStream("7 0.0 obj%x\n<< /S /JavaScript >>\n")],
    ["an object holding only a name", inStream("7 000000 obj%x\n/Launch\n")],
    [
      "an object with a comment before a 1100-byte run",
      inStream(`7 %a\n${" ".repeat(1100)}0 obj%x\n<< /S /JavaScript >>\n`),
    ],
    ["an object header with no space before obj", inStream("7 0obj%x\n<< /S /JavaScript >>\n")],
    ["an object after NUL white space", inStream("7 0\0\0obj%x\n<< /S /JavaScript >>\n")],
    [
      "an object whose gap is a chain of comments past 1024 bytes",
      inStream(`7 ${"%0123456789abcdef\n".repeat(80)}0 obj%x\n<< /S /JavaScript >>\n`),
    ],
    [
      "a stream word after a nested dictionary",
      join("%PDF-1.7\n1 0 obj\n<< /A << >> /B stream\n/S /JavaScript /JS (x) endstream >>\nendobj\n%%EOF\n"),
    ],
  ];
  it.each(hostile.flatMap(([name, bytes]) => [1, 7, 64, 4093, 1 << 20].map((size) => [name, bytes, size] as const)))(
    "%s is refused, whole or in chunks (%#)",
    async (_name, bytes, size) => {
      expect(await scanPdfChunks(chunked(bytes, size))).toMatchObject({ ok: false });
    },
  );

  it.each([1, 7, 64, 4093, 1 << 20])("a digit and 1500 NULs in image data pass (chunks of %i)", async (size) => {
    const data = join("x", "7", new Uint8Array(1500), "0", new Uint8Array(1500), "y");
    expect(await scanPdfChunks(chunked(image(data), size))).toEqual({ ok: true });
  });

  it("a refusal or a skip does not depend on where a chunk ends", async () => {
    const dict = join("%PDF-1.7\n1 0 obj\n<< /S /#4A#53 >>\nendobj\n%%EOF\n");
    const image = join(
      "%PDF-1.7\n1 0 obj\n<< /Length 30 /Filter /DCTDecode >>\nstream\n/JS /EF /RF 0123456789\nendstream\nendobj\n%%EOF\n",
    );
    for (let size = 1; size <= 60; size++) {
      expect(await scanPdfChunks(chunked(dict, size)), `dict ${size}`).toMatchObject({ ok: false, found: ["JS"] });
      expect(await scanPdfChunks(chunked(image, size)), `image ${size}`).toEqual({ ok: true });
    }
  });

  it("a stream with no endstream is refused, since nothing after it was read", async () => {
    const pdf = join("%PDF-1.7\n1 0 obj\n<< /Length 5 >>\nstream\nhello /S /JavaScript\n%%EOF\n");
    expect(await scanPdf(pdf)).toMatchObject({ ok: false, found: ["unscannable"] });
  });
});
