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
/** The pages read ahead of the one shown, so that a lost network does not stop the next steps. Public texts name the number. */
const AHEAD = 10;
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
 * than `keep` from the last one asked for are freed.
 * @param {string} bundle `.../b/<token>/`
 * @param {() => void} onChange a page landed or failed
 * @param {number} [device] the widest the page is shown, in device pixels: the window's by default
 * @param {number} [keep] the pages kept decoded either side; a row of them says itself which it keeps (`keep`)
 */
export function openDeck(bundle, onChange, device = devicePixelRatio * innerWidth, keep = WINDOW) {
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
  /** Each page read, as it came (compressed, so small), until the deck stops. @type {Map<number, Promise<Blob>>} */
  const blobs = new Map();
  /** Moved on by each `ahead`: an older run stops. */
  let run = 0;

  /** @param {number} n @returns {Promise<Blob>} */
  function bytes(n) {
    const held = blobs.get(n);
    if (held) return held;
    const read = index.where.then(({ pack, spans }) => {
      const span = spans[n - 1];
      if (!span) throw Error("page");
      const [start, length] = span;
      return get(pack, "blob", { Range: `bytes=${start}-${start + length - 1}` });
    });
    blobs.set(n, read);
    read.catch(() => blobs.delete(n));
    return read;
  }

  const drawn = shelf(bytes, (n) => blobs.delete(n), onChange, keep);

  return {
    /** The per-slide builds the bundle stores, or undefined for a deck without them. */
    timing: () => index.meta.then((m) => m.timing),

    shot: drawn.shot,
    keep: drawn.keep,

    /** Reads the AHEAD pages after page `n`, one after another; a read that fails ends the run. @param {number} n */
    async ahead(n) {
      const turn = ++run;
      for (let page = n + 1; page <= n + AHEAD && turn === run && !abort.signal.aborted; page++) {
        if (!(await bytes(page).then(Boolean, () => false))) return;
      }
    },

    /** A page that failed, and a deck that did, is read again at the next step, not at every paint. @param {number} n */
    retry(n) {
      if (drawn.retry(n) && index.failed) index = open();
    },

    stop() {
      abort.abort();
      drawn.stop();
      blobs.clear();
    },
  };
}

/**
 * The pages on show and near it, each drawn once: `shot(n)` is page n as a canvas, and those further than `keep` from the
 * last one asked for are freed.
 * @param {(n: number) => Promise<Blob>} bytes @param {(n: number) => void} forget what was read of a page would not draw
 * @param {() => void} onChange @param {number} keep
 */
function shelf(bytes, forget, onChange, keep) {
  /** @type {Map<number, Shot>} */
  const shots = new Map();
  /** Frees all but the pages from `from` to `to`. @param {number} from @param {number} to */
  function only(from, to) {
    for (const [at, old] of shots) {
      if (at >= from && at <= to) continue;
      old.stop();
      shots.delete(at);
    }
  }
  return {
    keep: only,
    /** @param {number} n */
    shot(n) {
      only(n - keep, n + keep);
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
      bytes(n)
        .then((blob) => (shot.stopped ? null : draw(canvas, blob)))
        .then((ratio) => {
          if (ratio === null) return;
          shot.ratio = ratio;
          shot.ready = true;
        })
        .catch(() => {
          shot.failed = true;
          // Bytes that would not draw are read again too.
          forget(n);
        })
        .then(() => shot.stopped || onChange());
      return shot;
    },
    /** Forgets a page that failed; whether there is one to read. @param {number} n */
    retry(n) {
      const held = shots.get(n);
      if (held && !held.failed) return false;
      shots.delete(n);
      return true;
    },
    stop() {
      for (const shot of shots.values()) shot.stop();
      shots.clear();
    },
  };
}

/**
 * The pages of a session's item for a page that drives it, which has no link to its bundle: each is read once, whoever
 * shows it. A photo or a film is one page.
 * @param {(n: number) => Promise<Blob>} read page n (1-based)
 * @returns {(onChange: () => void, keep?: number) => {shot: (n: number) => Shot, keep: (from: number, to: number) => void, retry: (n: number) => boolean, stop: () => void}}
 */
export function previewsOf(read) {
  /** @type {Map<number, Promise<Blob>>} */
  const blobs = new Map();
  const bytes = (/** @type {number} */ n) => {
    const blob = blobs.get(n) ?? read(n);
    blobs.set(n, blob);
    blob.catch(() => blobs.delete(n));
    return blob;
  };
  return (onChange, keep = WINDOW) => shelf(bytes, (n) => blobs.delete(n), onChange, keep);
}

/** Page `page` (1-based) of a session's item, read as the pairing: the credential is a header, which an <img> cannot carry. `small`: its small picture, which a photo or a film has in place of pages. @param {string} pid @param {string} item @param {number} page @param {boolean} [small] @returns {Promise<Blob>} */
export const pairedPage = (pid, item, page, small = false) =>
  api
    .call("GET", `/api/notes/slide?item=${encodeURIComponent(item)}&page=${page}${small ? "&small=1" : ""}`, {
      auth: pid,
      as: "blob",
    })
    .then((res) => (res.ok ? res.value : Promise.reject(Error(res.error))));

/** A page of a demo account: a picture of the site's own. @param {string} src @returns {Promise<Blob>} */
export const sitePicture = (src) =>
  fetch(src).then((res) => (res.ok ? res.blob() : Promise.reject(Error(String(res.status)))));
