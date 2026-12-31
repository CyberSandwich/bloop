// The QR as one SVG path, with 4 modules of quiet zone. Two grids, so no code changes size between refreshes: a pairing
// code's short address, in capitals (codes.js `codePath`), 33 modules across; anything longer 41, which its card is cut to.
import { encode } from "../vendor/uqr-1289037a/uqr.js";

const QR_MODULES = 41;
/** What packs tighter in a code, and the most of it that version 2 holds: at level M, and at Q, which the live address fits. */
const SHORT = /^[\dA-Z $%*+./:-]{1,38}$/;
const AT_Q = 29;

/** @param {string} text @returns {boolean[][]} */
export function qrMatrix(text) {
  const short = SHORT.test(text);
  const version = short ? 2 : 4;
  const ecc = short && text.length <= AT_Q ? "Q" : "M";
  return encode(text, { ecc, minVersion: version, maxVersion: version, border: 4 }).data;
}

/**
 * The part of a drawing of `modules` a box of `side` device pixels shows: whole device pixels for each module, what is left
 * over white on all sides. @param {number} side @param {number} modules
 */
export function qrView(side, modules) {
  const px = Math.max(1, Math.floor(side / modules));
  const from = -Math.floor((side - px * modules) / 2) / px;
  return `${from} ${from} ${side / px} ${side / px}`;
}

/** Horizontal runs of dark modules as `M x y h n v1 h-n z`; the path fills in the panel's ink color. */
export function qrPath(/** @type {boolean[][]} */ matrix) {
  const parts = [];
  for (const [y, row] of matrix.entries()) {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < row.length && row[x]) x += 1;
      parts.push(`M${start} ${y}h${x - start}v1h-${x - start}z`);
    }
  }
  return parts.join("");
}

/** CSS pixels for the whole code: whole device pixels per module, `room` at most, never below 2 per module. */
export function qrSize(/** @type {number} */ room, /** @type {number} */ dpr) {
  const perModule = Math.max(2, Math.floor((room * dpr) / QR_MODULES));
  return (perModule * QR_MODULES) / dpr;
}
