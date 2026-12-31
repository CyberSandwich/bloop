// A link's QR code, the one the room shows (core/qr.js), downloaded as a picture for a slide or a poster.
import { qrMatrix, qrPath } from "./qr.js";
import { el } from "./ui.js";

/** Pixels a module gets: sharp in print. */
const SCALE = 32;

/** @param {string} url where it leads @param {string} file the picture's name */
export function saveQr(url, file) {
  const matrix = qrMatrix(url);
  const side = String(matrix.length * SCALE);
  const canvas = el("canvas", { width: side, height: side });
  const g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
  g.scale(SCALE, SCALE);
  g.fillStyle = "#fff";
  g.fillRect(0, 0, matrix.length, matrix.length);
  g.fillStyle = "#000";
  g.fill(new Path2D(qrPath(matrix)));
  el("a", { href: canvas.toDataURL("image/png"), download: file }).click();
}
