// Writes a flat picture (a screenshot, a slide, a logo) as a PNG that keeps every pixel. A canvas's own PNG is up to
// twice as large on these: it filters each row, which hides the repeats deflate finds in flat color. Holds no chunk
// but what draws the picture, so no metadata.

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const MOST_COLORS = 256;

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

/** @param {string} type @param {ArrayLike<number>} data */
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) {
    crc = /** @type {number} */ (CRC[(crc ^ /** @type {number} */ (out[i])) & 255]) ^ (crc >>> 8);
  }
  view.setUint32(8 + data.length, crc ^ 0xffffffff);
  return out;
}

/**
 * The rows as palette indexes, or null over 256 colors.
 * @param {Uint8ClampedArray} px RGBA @param {number} width @param {number} height
 */
function indexed(px, width, height) {
  const rows = new Uint8Array((width + 1) * height);
  /** @type {Map<number, number>} */
  const seen = new Map();
  const palette = [];
  let last = -1;
  let index = 0;
  for (let y = 0, at = 0; y < height; y++) {
    const row = y * (width + 1) + 1;
    for (let x = 0; x < width; x++, at += 4) {
      const r = /** @type {number} */ (px[at]);
      const g = /** @type {number} */ (px[at + 1]);
      const b = /** @type {number} */ (px[at + 2]);
      const color = (r << 16) | (g << 8) | b;
      if (color !== last) {
        last = color;
        const known = seen.get(color);
        if (known === undefined) {
          if (seen.size === MOST_COLORS) return null;
          index = seen.size;
          seen.set(color, index);
          palette.push(r, g, b);
        } else index = known;
      }
      rows[row + x] = index;
    }
  }
  return { rows, palette };
}

/** Each row behind its filter byte, 0 for none. @param {Uint8ClampedArray} px @param {number} width @param {number} height @param {3 | 4} each */
function plain(px, width, height, each) {
  const rows = new Uint8Array((width * each + 1) * height);
  for (let y = 0, at = 0, to = 0; y < height; y++) {
    to++;
    for (let x = 0; x < width; x++, at += 4) {
      for (let i = 0; i < each; i++) rows[to++] = /** @type {number} */ (px[at + i]);
    }
  }
  return rows;
}

/**
 * Null where the browser has no CompressionStream (Safari before 16.4).
 * @param {Uint8ClampedArray} px RGBA, sRGB
 * @param {number} width
 * @param {number} height
 * @param {boolean} alpha
 * @returns {Promise<Blob | null>}
 */
export async function writePng(px, width, height, alpha) {
  if (typeof CompressionStream !== "function") return null;
  const few = alpha ? null : indexed(px, width, height);
  const rows = few?.rows ?? plain(px, width, height, alpha ? 4 : 3);
  const packed = new Blob([rows]).stream().pipeThrough(new CompressionStream("deflate"));
  const data = new Uint8Array(await new Response(packed).arrayBuffer());
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head.set([8, few ? 3 : alpha ? 6 : 2], 8);
  const parts = [Uint8Array.from(SIGNATURE), chunk("IHDR", head), chunk("sRGB", [0])];
  if (few) parts.push(chunk("PLTE", few.palette));
  parts.push(chunk("IDAT", data), chunk("IEND", []));
  return new Blob(parts, { type: "image/png" });
}
