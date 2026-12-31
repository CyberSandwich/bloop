// A photo is re-encoded on the phone before it is sent: smaller on venue Wi-Fi, and neither a canvas nor png.js writes
// metadata, so the GPS location and every other Exif, XMP or IPTC field are gone (VID-04's photo twin). The server
// checks all stay.
import { writePng } from "./png.js";

/** The pixels a 4K screen shows, whichever way the picture stands: more would only make the wait longer. */
const LONG_SIDE = 3840;
const SHORT_SIDE = 2160;
/** The most an iPhone before iOS 18 gives one canvas. */
const CANVAS_PIXELS = 4096 * 4096;
const QUALITY = 0.85;
/**
 * Safari, and every browser on an iPhone, writes with Apple's encoder: this looks like QUALITY does elsewhere, for up
 * to half the bytes 0.85 takes there.
 */
const APPLE_QUALITY = 0.65;
/** Exact pixels are worth this many times a JPEG's bytes: a canvas's JPEG smears small colored text at any quality. */
const EXACT = 2;
/** The share of pixels like the one before them: under 0.25 in photos, over 0.6 in screenshots, slides and logos. */
const FLAT = 0.5;

/**
 * Whole pixels, at most LONG_SIDE by SHORT_SIDE either way up; a smaller image keeps its size.
 * @param {number} width
 * @param {number} height
 */
export function fitSize(width, height) {
  const scale = Math.min(1, LONG_SIDE / Math.max(width, height), SHORT_SIDE / Math.min(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * @typedef {object} Surface
 * @property {(bitmap: unknown) => void} draw the bitmap, scaled to the surface
 * @property {() => Uint8ClampedArray} pixels RGBA, sRGB
 * @property {(type: string) => Promise<Blob | null>} encode
 */
/** What the browser provides, so the unit tests (no canvas) can fake it.
 * @typedef {object} PhotoEnv
 * @property {(src: unknown, options: object, crop?: readonly number[]) => Promise<{width: number, height: number, close?: () => void}>} decode
 *   `crop`: x, y, width, height of the part taken
 * @property {(width: number, height: number) => Surface} surface
 */

/** @returns {PhotoEnv} */
function browserEnv() {
  const g = /** @type {any} */ (globalThis);
  const quality = g.navigator?.vendor?.startsWith("Apple") ? APPLE_QUALITY : QUALITY;
  return {
    decode: (src, options, crop) =>
      crop ? g.createImageBitmap(src, ...crop, options) : g.createImageBitmap(src, options),
    surface(width, height) {
      const canvas =
        typeof g.OffscreenCanvas === "function"
          ? new g.OffscreenCanvas(width, height)
          : Object.assign(g.document.createElement("canvas"), { width, height });
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.imageSmoothingQuality = "high";
      return {
        draw: (bitmap) => ctx.drawImage(bitmap, 0, 0, width, height),
        pixels: () => ctx.getImageData(0, 0, width, height).data,
        encode: (type) =>
          canvas.convertToBlob
            ? canvas.convertToBlob({ type, quality })
            : new Promise((done) => canvas.toBlob(done, type, quality)),
      };
    },
  };
}

/** @param {Uint8ClampedArray} px RGBA */
function look(px) {
  let same = 0;
  let alpha = px[3] !== 255;
  for (let i = 4; i < px.length; i += 4) {
    if (px[i] === px[i - 4] && px[i + 1] === px[i - 3] && px[i + 2] === px[i - 2]) same++;
    if (px[i + 3] !== 255) alpha = true;
  }
  return { alpha, flat: same * 4 > px.length * FLAT };
}

/**
 * A flat picture as png.js writes it, at its own size: scaling blends its few colors into many, and the smaller PNG has
 * up to five times the bytes. Null where one canvas cannot hold it or the browser cannot write it.
 * @param {PhotoEnv} env @param {{width: number, height: number}} bitmap @param {boolean} alpha
 * @param {Surface | null} drawn the surface that holds it at its own size already
 */
async function flatPng(env, bitmap, alpha, drawn) {
  const { width, height } = bitmap;
  if (width * height > CANVAS_PIXELS) return null;
  try {
    const surface = drawn ?? env.surface(width, height);
    if (!drawn) surface.draw(bitmap);
    return await writePng(surface.pixels(), width, height, alpha);
  } catch {
    return null;
  }
}

/**
 * The file to send for a JPEG, PNG or HEIC, without metadata. A photo is a JPEG of no more pixels than a 4K screen
 * shows; a flat picture a PNG while that costs at most EXACT times the JPEG; transparency always a PNG. The original's
 * bytes never go, even when smaller, so Privacy 3.4 holds for every photo. `decode`: this browser cannot read it (a
 * HEIC outside Safari among them); `encode`: it read it but wrote neither type; `large`: the re-encode is over the cap.
 * @param {File} file
 * @param {number} maxBytes
 * @param {PhotoEnv} [env]
 * @param {boolean} [square] only the square at its middle
 * @returns {Promise<{ok: true, file: File} | {ok: false, reason: "decode" | "encode" | "large"}>}
 */
export async function preparePhoto(file, maxBytes, env = browserEnv(), square = false) {
  let bitmap;
  try {
    bitmap = await env.decode(file, { imageOrientation: "from-image" });
    if (square && bitmap.width !== bitmap.height) {
      const whole = bitmap;
      const side = Math.min(whole.width, whole.height);
      const at = [Math.floor((whole.width - side) / 2), Math.floor((whole.height - side) / 2), side, side];
      bitmap = await env.decode(whole, {}, at);
      whole.close?.();
    }
  } catch {
    return { ok: false, reason: "decode" };
  }
  const { width, height } = fitSize(bitmap.width, bitmap.height);
  let source = bitmap;
  if (width < bitmap.width || height < bitmap.height) {
    try {
      const small = await env.decode(bitmap, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
      if (small.width === width && small.height === height) source = small;
    } catch {
      // the drawImage below scales it
    }
  }
  const jpeg = /\.jpe?g$/i.test(file.name);
  let blob = null;
  try {
    const surface = env.surface(width, height);
    surface.draw(source);
    const { alpha, flat } = jpeg ? { alpha: false, flat: false } : look(surface.pixels());
    const png =
      (flat ? await flatPng(env, bitmap, alpha, width === bitmap.width ? surface : null) : null) ??
      (alpha || flat ? await surface.encode("image/png") : null);
    blob = png;
    if (!alpha) {
      blob = await surface.encode("image/jpeg");
      if (png && blob && png.size <= Math.min(blob.size * EXACT, maxBytes)) blob = png;
    }
    if (blob?.type !== "image/png" && (alpha || blob?.type !== "image/jpeg")) blob = null;
  } catch {
    // reported as encode below
  } finally {
    if (source !== bitmap) source.close?.();
    bitmap.close?.();
  }
  if (!blob) return { ok: false, reason: "encode" };
  if (blob.size > maxBytes) return { ok: false, reason: "large" };
  const { type } = blob;
  const name = file.name.replace(/\.\w+$/, type === "image/png" ? ".png" : ".jpg");
  return { ok: true, file: new File([blob], name, { type }) };
}
