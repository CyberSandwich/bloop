// A converted deck's pages, drawn (seam: open path). The pages of a deck sit in one pack read by range, and the CSP has
// no blob: for an <img>, so each page is decoded and drawn to a canvas. Lazy: the screen loads it with its first live
// deck, the phone with its first preview.
import { MINUTE_MS } from "../shared/units.js";
import { createApi } from "./api.js";
import { retryIn } from "./channel.js";

/** @typedef {{node: HTMLCanvasElement, ratio?: number, ready: boolean, failed: boolean, fraction: number | null, stop: () => void, stopped?: boolean}} Shot */

const api = createApi();

/** A page that has not come by now has failed (a read is read again at the next step to it). */
const READ_MS = MINUTE_MS;

/** How often slides.json is read before the pages are given up: about 40 s of waits in all. */
const TRIES = 6;
/** The failures that may pass. The file origin's refusals carry no CORS header, so a dead link reads as `offline` too. */
const PASSING = ["offline", "service_down", "internal", "network_blocked", "rate_limited"];

/** The pages kept decoded either side of the one shown. */
const WINDOW = 2;
/** The widest decode a page is asked for, in device pixels. */
const WIDE = 2400;

/**
 * Decodes `blob` onto `canvas`; the page's width over its height.
 * @param {HTMLCanvasElement} canvas @param {Blob} blob
 */
async function draw(canvas, blob) {
  const bitmap = await createImageBitmap(blob);
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  const ratio = bitmap.width / bitmap.height;
  bitmap.close();
  return ratio;
}

/** The pack of the smallest width that is sharp at this size, else the widest. @param {string[]} widths */
const widthFor = (widths, device = WIDE) => {
  const sorted = widths.map(Number).sort((a, b) => a - b);
  return String(sorted.find((w) => w >= device) ?? sorted.at(-1));
};

/**
 * A deck's pages by bundle link, one range read each; `shot(n)` is page n (1-based) as a canvas, and pages further
 * than WINDOW from the last one asked for are freed.
 * @param {string} bundle `.../b/<token>/`
 * @param {() => void} onChange a page landed or failed
 * @param {number} [device] the widest the page is shown, in device pixels: the window's by default
 */
export function openDeck(bundle, onChange, device = devicePixelRatio * innerWidth) {
  const abort = new AbortController();
  const get = (
    /** @type {string} */ path,
    /** @type {"json" | "blob"} */ as,
    /** @type {Record<string, string>} */ headers = {},
  ) =>
    api.call("GET", bundle + path, { file: true, as, headers, signal: abort.signal, timeout: READ_MS }).then((res) => {
      if (!res.ok) throw Error(res.error);
      return res.value;
    });
  /** @returns {Promise<any>} */
  const read = (tries = 1) =>
    get("slides.json", "json").catch(async (e) => {
      if (abort.signal.aborted || tries === TRIES || !PASSING.includes(e.message)) throw e;
      await new Promise((done) => setTimeout(done, retryIn(tries)));
      return read(tries + 1);
    });
  /** What the deck says of itself, and from it the pack to read and where each page sits in it. */
  function open() {
    const meta = read();
    const where = meta.then((m) => {
      const w = widthFor(Object.keys(m.packs), device);
      const spans = m.offsets?.[w];
      if (!Array.isArray(spans)) throw Error("slides.json");
      return {
        pack: `s/${w}.pack`,
        spans: /** @type {[number, number][]} */ (spans),
      };
    });
    const opened = { meta, where, failed: false };
    where.catch(() => {
      opened.failed = true;
    });
    return opened;
  }
  let index = open();
  /** @type {Map<number, Shot>} */
  const shots = new Map();

  return {
    /** The per-slide builds the bundle stores, or undefined for a deck without them. */
    timing: () => index.meta.then((m) => m.timing),

    /** @param {number} n */
    shot(n) {
      for (const [at, old] of shots) {
        if (Math.abs(at - n) > WINDOW) {
          old.stop();
          shots.delete(at);
        }
      }
      const held = shots.get(n);
      if (held) return held;
      const canvas = document.createElement("canvas");
      canvas.setAttribute("role", "img");
      /** @type {Shot} */
      const shot = {
        node: canvas,
        ready: false,
        failed: false,
        fraction: null,
        stop: () => {
          canvas.width = 0;
          shot.stopped = true;
        },
      };
      shots.set(n, shot);
      index.where
        .then(({ pack, spans }) => {
          const span = spans[n - 1];
          if (!span) throw Error("page");
          const [start, length] = span;
          return get(pack, "blob", { Range: `bytes=${start}-${start + length - 1}` });
        })
        .then((blob) => (shot.stopped ? null : draw(canvas, blob)))
        .then((ratio) => {
          if (ratio === null) return;
          shot.ratio = ratio;
          shot.ready = true;
        })
        .catch(() => {
          shot.failed = true;
        })
        .then(() => shot.stopped || onChange());
      return shot;
    },

    /** A page that failed, and a deck that did, is read again at the next step, not at every paint. @param {number} n */
    retry(n) {
      const held = shots.get(n);
      if (held && !held.failed) return;
      shots.delete(n);
      if (index.failed) index = open();
    },

    stop() {
      abort.abort();
      for (const shot of shots.values()) shot.stop();
      shots.clear();
    },
  };
}

/**
 * The phone's preview of one page: the 480-wide rendition, read as the pairing (the credential is a header, so an
 * <img> cannot carry it). `ready` settles when it is drawn or has failed.
 * @param {string} pid @param {string} item the item's id @param {number} page 1-based
 */
export function previewOf(pid, item, page) {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  const ready = api
    .call("GET", `/api/notes/slide?item=${encodeURIComponent(item)}&page=${page}`, { auth: pid, as: "blob" })
    .then((res) => (res.ok ? draw(canvas, res.value) : Promise.reject(Error(res.error))))
    .then(() => true)
    .catch(() => false);
  return { canvas, ready };
}
