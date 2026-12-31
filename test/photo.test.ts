// What a picked photo becomes before it is sent (public/js/core/photo.js, png.js), on a browser made of plain arrays.
import { inflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type PhotoEnv, preparePhoto } from "../public/js/core/photo.js";

const GPS = "GPSLatitude 51.5";
type Px = (i: number) => [number, number, number, number];
const FLAT_TEXT: Px = (i) => (i % 9 ? [255, 255, 255, 255] : [200, 0, 0, 255]);
const NOISE: Px = (i) => [(i * 7919) % 251, (i * 104729) % 241, (i * 31) % 239, 255];

/** `jpeg`: the bytes the canvas's JPEG takes. */
function browser(width: number, height: number, at: Px, jpeg = 1e6) {
  const asked: string[] = [];
  const env: PhotoEnv = {
    decode: async (_src, options) => {
      const o = options as { resizeWidth?: number; resizeHeight?: number };
      return { width: o.resizeWidth ?? width, height: o.resizeHeight ?? height };
    },
    surface: (w, h) => ({
      draw() {},
      pixels: () => Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => at(i >> 2)[i & 3] as number),
      encode: async (type) => {
        asked.push(type);
        return new Blob([new Uint8Array(type === "image/png" ? 50 : jpeg)], { type });
      },
    }),
  };
  return { env, asked };
}
const picked = (name: string, size = 5000) => new File([GPS, new Uint8Array(size)], name);
async function sent(file: File, env: PhotoEnv) {
  const out = await preparePhoto(file, 1e9, env);
  if (!out.ok) throw new Error(out.reason);
  return { name: out.file.name, type: out.file.type, bytes: new Uint8Array(await out.file.arrayBuffer()) };
}

/** A PNG's chunks by name, and its rows without their filter byte, as RGB or RGBA. */
function read(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.length);
  const chunks: [string, Uint8Array][] = [];
  for (let at = 8; at < png.length; ) {
    const length = view.getUint32(at);
    chunks.push([String.fromCharCode(...png.subarray(at + 4, at + 8)), png.subarray(at + 8, at + 8 + length)]);
    at += 12 + length;
  }
  const part = (name: string) => chunks.find(([n]) => n === name)?.[1] ?? new Uint8Array();
  const width = new DataView(part("IHDR").buffer, part("IHDR").byteOffset).getUint32(0);
  const color = part("IHDR")[9];
  const each = color === 3 ? 1 : color === 2 ? 3 : 4;
  const rows = inflateSync(part("IDAT"));
  const samples = [...rows].filter((_, i) => i % (width * each + 1));
  const palette = part("PLTE");
  return {
    names: chunks.map(([n]) => n),
    samples: color === 3 ? samples.flatMap((k) => [...palette.subarray(k * 3, k * 3 + 3)]) : samples,
  };
}
const pixels = (n: number, at: Px, each: number) => Array.from({ length: n }, (_, i) => at(i).slice(0, each)).flat();

afterEach(() => vi.unstubAllGlobals());

describe("a picked photo", () => {
  it.each([
    ["few colors", FLAT_TEXT, 3],
    ["clear", ((i) => [9, 9, 9, i % 50 ? 0 : 255]) as Px, 4],
  ])("VID-04 a flat picture (%s) goes as a PNG with every pixel and nothing beside them", async (_, at, each) => {
    const out = await sent(picked("Shot.png"), browser(120, 90, at).env);
    expect([out.name, out.type]).toEqual(["Shot.png", "image/png"]);
    const png = read(out.bytes);
    expect(png.names.filter((n) => n !== "PLTE")).toEqual(["IHDR", "sRGB", "IDAT", "IEND"]);
    expect(png.samples).toEqual(pixels(120 * 90, at, each));
  });

  it("VID-04 never sends the original's bytes, also when they are fewer", async () => {
    const out = await sent(picked("Small.jpg", 100), browser(120, 90, NOISE).env);
    expect(out.bytes.length).toBe(1e6);
    expect(new TextDecoder().decode(out.bytes)).not.toContain("GPS");
  });
});
