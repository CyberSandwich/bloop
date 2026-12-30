// What the viewer puts on the stage besides pages: a photo read by script and drawn on a canvas, and a video
// (viewer-video.js). Each is a Shot the viewer keeps by the item's id.
/** @import {Sound} from "../../src/shared/protocol.ts" */
import { createApi } from "./core/api.js";
import { el } from "./core/ui.js";
import { MINUTE_MS } from "./shared/units.js";

const api = createApi();

/** A photo's read on the stage, which may be large on a slow link. */
const MEDIA_READ_MS = 5 * MINUTE_MS;

/** @typedef {{play: boolean, sound: Sound}} Tune */
/** @typedef {{node?: HTMLCanvasElement | HTMLVideoElement, ratio?: number | null, ready: boolean, failed: boolean, fraction: number | null, stop: () => void, stopped?: boolean, tune?: (want: Tune, retune: (next: Tune) => void) => void}} Shot */

/** The item on the stage, never the inert last one fading out over it. */
export const STAGED = "picture:not([inert]) img, canvas:not([inert]), video:not([inert])";

/**
 * A photo's view link, read by script to count its bytes, drawn on a canvas: the CSP has no blob: for an <img>.
 * @param {string} url
 * @param {(shot: Shot) => void} onProgress
 * @param {(shot: Shot) => void} onDone loaded or failed; never after stop
 * @returns {Shot}
 */
export function shoot(url, onProgress, onDone) {
  const abort = new AbortController();
  const canvas = el("canvas", { role: "img" });
  /** @type {Shot} */
  const shot = {
    node: canvas,
    ready: false,
    failed: false,
    fraction: null,
    // A zero-size canvas frees its pixels.
    stop: () => {
      abort.abort();
      canvas.width = 0;
    },
  };
  const read = () =>
    api.call("GET", url, {
      file: true,
      as: "blob",
      signal: abort.signal,
      timeout: MEDIA_READ_MS,
      onProgress: (f) => {
        shot.fraction = f;
        onProgress(shot);
      },
    });
  // Read once more by the same link: a new one would spend the item's few.
  read()
    .then((res) => (res.ok || abort.signal.aborted ? res : new Promise((done) => setTimeout(done, 1000)).then(read)))
    .then((res) => {
      if (!res.ok) throw Error(res.error);
      return createImageBitmap(res.value, { imageOrientation: "from-image" });
    })
    .then((bitmap) => {
      if (abort.signal.aborted) return bitmap.close();
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
      shot.ratio = bitmap.width / bitmap.height;
      bitmap.close();
      shot.ready = true;
    })
    .catch(() => {
      shot.failed = true;
    })
    .then(() => abort.signal.aborted || onDone(shot));
  return shot;
}

/** viewer-video.js fills it in. @param {string} url @param {(shot: Shot) => void} onChange */
export function film(url, onChange) {
  let live = true;
  /** @type {Shot} */
  const shot = {
    ready: false,
    failed: false,
    fraction: null,
    stop: () => {
      live = false;
    },
  };
  import("./viewer-video.js").then(
    (m) => live && m.roll(shot, url, onChange),
    () => {
      if (!live) return;
      shot.failed = true;
      onChange(shot);
    },
  );
  return shot;
}
