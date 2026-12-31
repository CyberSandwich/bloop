// A small preview of a file the page already holds, made on the device and never uploaded: a picture scaled to cover a
// square, or a video's first usable frame. Loaded on intent (a lazy import), so the first paint never carries it.
// Every local preview is made here, and is the caller's to let go (`thumbShelf` does).
import { mediaOf } from "./drop.js";
import { holdThumb } from "./own-thumbs.js";

const SIZE = 96;
const TIMEOUT_MS = 4000;
const SEEK_S = 0.1;

/** @param {File} file @returns {"image" | "video" | null} the browser's type, else the name's: a picker may leave the type empty */
function previewKind(file) {
  if (file.type.startsWith("image/")) return "image";
  return mediaOf(file.name) ?? (file.type.startsWith("video/") ? "video" : null);
}

/** @typedef {{source: CanvasImageSource, w: number, h: number}} Frame */

/** @param {File} file @param {(free: () => void) => void} keep @returns {Promise<Frame>} */
async function imageFrame(file, keep) {
  const bitmap = await createImageBitmap(file);
  keep(() => bitmap.close());
  return { source: bitmap, w: bitmap.width, h: bitmap.height };
}

/** The frame at about 0.1 s, muted and inline so no phone browser asks to play it. @param {File} file @param {(free: () => void) => void} keep @returns {Promise<Frame>} */
function videoFrame(file, keep) {
  return new Promise((ok, no) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    keep(() => {
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
    });
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.onerror = () => no(new Error("undecodable"));
    video.onloadeddata = () => {
      video.currentTime = Math.min(SEEK_S, (video.duration || SEEK_S) / 2);
    };
    video.onseeked = () => ok({ source: video, w: video.videoWidth, h: video.videoHeight });
    video.src = url;
  });
}

/** The picture small, scaled to cover a square. @param {Frame} frame @returns {HTMLCanvasElement} */
export function cover({ source, w, h }) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const scale = Math.max(SIZE / w, SIZE / h);
  canvas.getContext("2d")?.drawImage(source, (SIZE - w * scale) / 2, (SIZE - h * scale) / 2, w * scale, h * scale);
  return canvas;
}

/** @param {File} file @param {(free: () => void) => void} keep @param {() => boolean} over @returns {Promise<string | null>} */
async function render(file, keep, over) {
  const kind = previewKind(file);
  const frame = await (kind === "video" ? videoFrame(file, keep) : imageFrame(file, keep));
  if (!frame.w || !frame.h || over()) return null;
  return holdThumb(cover(frame), file);
}

/**
 * @param {File} file
 * @returns {Promise<string | null>} the key of a 96 px cover thumbnail (core/own-thumbs.js); null for any other
 *   type, a picture the browser cannot decode (HEIC off Safari) and anything that fails or takes over 4 s
 */
export async function fileThumb(file) {
  if (!previewKind(file)) return null;
  let free = () => {};
  let over = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  try {
    return await Promise.race([
      render(
        file,
        (f) => {
          free = f;
          // A decode that ends after the timeout frees at once: nothing is waiting for it.
          if (over) f();
        },
        () => over,
      ),
      new Promise((ok) => {
        timer = setTimeout(() => ok(null), TIMEOUT_MS);
      }),
    ]);
  } catch {
    return null;
  } finally {
    over = true;
    clearTimeout(timer);
    free();
  }
}
