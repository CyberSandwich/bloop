// The screen's end of the animated view (seam: animated view; the frame's end is player/frame.js). It runs one sandboxed
// iframe on the file origin, hands it the deck's bytes once, and drives the player to a (page, step) the screen asks for.
// Any failure ends the frame and tells the caller once (`onFail`), and the caller shows the page's image again: nothing
// here is ever the only way to see a page. Lazy: the screen loads it for a live deck that carries motion (design rule 6).
//
// A frame message counts only from this iframe's window, origin "null" (the sandbox), a known type, bounded numbers and
// this frame's nonce (ANIM-02); a second `load` of the iframe means it navigated and ends it (ANIM-03). The bytes go
// once, after the frame's hello, by transfer (ANIM-04).
import { MIB, MINUTE_MS } from "../shared/units.js";
import { createApi } from "./api.js";
import { check, fromPlayer, MAX_STEPS, pagePlan, resolve, toPlayer } from "./steps.js";
import { still } from "./still.js";

/** From the deck's bytes sent to the player mounted. */
export const READY_MS = 10_000;
/** A command answered, or the frame is gone. */
export const ACK_MS = 2_000;
/** A slide change or build left to finish on its own before the player is seeked to the place. */
export const SETTLE_MS = 5_000;
/** The deck's download; images show meanwhile, so it may be slow. */
const DECK_MS = 5 * MINUTE_MS;
const MAX_SLIDES = 5000;
/** The most a deck's zip may hold, read from its central directory before the converter sees a byte. */
export const MAX_ENTRIES = 10_000;
export const MAX_UNPACKED = 512 * MIB;
const MAX_NONCE = 64;

/**
 * Why a frame ended. "unavailable": the route answered 404 (images by design). Others are the section 0 fallbacks.
 * @typedef {"unavailable" | "fetch" | "limits" | "hello" | "ready" | "ack" | "navigated" | "error" | "stuck" | "motion"
 *   | "timing" | "diagnostics" | "slides" | "triggers" | "steps"} Reason
 */
/** @typedef {{page: number, step: number, steps: number, running: boolean}} Shown */
/** @typedef {{fetch: number, load: number, convert: number, mount: number, total: number}} Split */
/**
 * @typedef {object} Handle
 * @property {HTMLIFrameElement} frame the caller places it over the stage
 * @property {(page: number, step: number) => {page: number, step: number, steps: number}} go the first call starts the deck's download; returns the place as resolved
 * @property {() => void} dispose
 * @property {((info: {ms: Split, slides: number}) => void) | null} onReady
 * @property {((shown: Shown) => void) | null} onState the page and build the player reached (running while its last build plays)
 * @property {((reason: Reason) => void) | null} onFail once, after the frame is gone
 */

/** @param {unknown} v @param {number} max @returns {v is number} */
const int = (v, max) => Number.isInteger(v) && /** @type {number} */ (v) >= 0 && /** @type {number} */ (v) <= max;
/** @param {unknown} v */
const ms = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

/**
 * A message from the frame as the schema allows, else null.
 * @param {any} d
 */
function parse(d) {
  if (!d || typeof d !== "object" || typeof d.nonce !== "string" || !d.nonce || d.nonce.length > MAX_NONCE) return null;
  const limit = MAX_STEPS + 1;
  switch (d.t) {
    case "hello":
      return { t: /** @type {const} */ ("hello"), nonce: d.nonce };
    case "ready":
      return int(d.slides, MAX_SLIDES) &&
        Array.isArray(d.steps) &&
        d.steps.length === d.slides &&
        d.steps.every((/** @type {unknown} */ n) => int(n, limit)) &&
        int(d.diagnostics, Number.MAX_SAFE_INTEGER)
        ? {
            t: /** @type {const} */ ("ready"),
            nonce: d.nonce,
            slides: d.slides,
            steps: /** @type {number[]} */ (d.steps),
            diagnostics: d.diagnostics,
            ms: {
              load: ms(d.ms?.load),
              convert: ms(d.ms?.convert),
              mount: ms(d.ms?.mount),
            },
          }
        : null;
    case "state":
      return int(d.seq, Number.MAX_SAFE_INTEGER) &&
        int(d.slide, MAX_SLIDES) &&
        int(d.step, limit) &&
        int(d.steps, limit) &&
        typeof d.running === "boolean" &&
        typeof d.transition === "boolean"
        ? {
            t: /** @type {const} */ ("state"),
            nonce: d.nonce,
            seq: d.seq,
            slide: d.slide,
            step: d.step,
            running: d.running,
            transition: d.transition,
          }
        : null;
    case "error":
      return { t: /** @type {const} */ ("error"), nonce: d.nonce };
    default:
      return null;
  }
}

/**
 * Whether a zip stays inside the caps, by its central directory alone: entry count and declared unpacked sizes. Read the
 * way the vendored converter's ZipArchive reads it (last end record in the final 64 KiB, count at +10, size at +12, offset
 * at +16) and stricter: a zip64 or multi-disk archive, trailing bytes after the end record, a directory that does not hold
 * what its end record counts, or one that is cut short is refused. Declared sizes are not inflated sizes: the converter's
 * inflate must cap its own output.
 * @param {ArrayBuffer} buffer
 */
export function withinLimits(buffer) {
  if (buffer.byteLength < 22) return false;
  const v = new DataView(buffer);
  const end = Math.max(0, buffer.byteLength - 22 - 0xffff);
  let at = buffer.byteLength - 22;
  while (at >= end && v.getUint32(at, true) !== 0x06054b50) at -= 1;
  if (at < end) return false;
  const count = v.getUint16(at + 10, true);
  const size = v.getUint32(at + 12, true);
  const offset = v.getUint32(at + 16, true);
  const split =
    v.getUint16(at + 4, true) !== 0 || v.getUint16(at + 6, true) !== 0 || v.getUint16(at + 8, true) !== count;
  if (split || at + 22 + v.getUint16(at + 20, true) !== buffer.byteLength) return false;
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff || count > MAX_ENTRIES) return false;
  let p = offset;
  let unpacked = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buffer.byteLength || v.getUint32(p, true) !== 0x02014b50) return false;
    const bytes = v.getUint32(p + 24, true);
    if (bytes === 0xffffffff) return false;
    unpacked += bytes;
    if (unpacked > MAX_UNPACKED) return false;
    p += 46 + v.getUint16(p + 28, true) + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return p - offset === size;
}

/**
 * Opens the animated view of a deck. The frame loads at once and waits (warm); the deck downloads at the first `go`.
 * @param {string} bundleUrl `https://<file origin>/b/<token>/`
 * @param {unknown} timing the stored `slides.json` `timing`
 * @param {{host: Element, title: string}} where
 * @returns {Handle}
 */
export function open(bundleUrl, timing, { host, title }) {
  const base = bundleUrl.endsWith("/") ? bundleUrl : `${bundleUrl}/`;
  const api = createApi();
  const abort = new AbortController();
  let pages = pagePlan(timing);

  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("inert", "");
  frame.title = title;
  frame.src = new URL("/x/player", base).href;

  let dead = false;
  let loads = 0;
  let nonce = "";
  let fetching = false;
  /** @type {ArrayBuffer | null} */
  let bytes = null;
  let fetchMs = 0;
  let posted = false;
  let ready = false;
  /** @type {{page: number, step: number} | null} */
  let wanted = null;
  /** @type {{play: boolean, seek: boolean, waited: boolean}} */
  let tried = { play: false, seek: false, waited: false };
  /** @type {{seq: number, how: "play" | "seek"} | null} */
  let inflight = null;
  let seq = 0;
  let applied = 0;
  /** @type {{slide: number, step: number, running: boolean, transition: boolean} | null} */
  let cur = null;
  let emitted = "";
  /** @type {Record<"hello" | "ready" | "ack" | "settle", ReturnType<typeof setTimeout> | undefined>} */
  const clocks = {
    hello: undefined,
    ready: undefined,
    ack: undefined,
    settle: undefined,
  };
  const after = (
    /** @type {keyof typeof clocks} */ name,
    /** @type {number} */ delay,
    /** @type {() => void} */ fn,
  ) => {
    clearTimeout(clocks[name]);
    clocks[name] = setTimeout(fn, delay);
  };
  const stop = (/** @type {keyof typeof clocks} */ name) => clearTimeout(clocks[name]);

  /** @type {Handle} */
  const handle = {
    frame,
    go,
    dispose,
    onReady: null,
    onState: null,
    onFail: null,
  };

  /** @param {Reason} reason */
  function fail(reason) {
    if (dead) return;
    dispose();
    handle.onFail?.(reason);
  }

  function dispose() {
    dead = true;
    for (const name of /** @type {(keyof typeof clocks)[]} */ (Object.keys(clocks))) stop(name);
    abort.abort();
    globalThis.removeEventListener("message", onMessage);
    frame.remove();
  }

  const post = (/** @type {object} */ m, /** @type {Transferable[]} */ transfer = []) =>
    frame.contentWindow?.postMessage(m, "*", transfer);

  function sendDeck() {
    if (!bytes || !nonce || posted || dead) return;
    if (!withinLimits(bytes)) return fail("limits");
    posted = true;
    const buffer = bytes;
    bytes = null;
    post({ t: "deck", nonce, bytes: buffer }, [buffer]);
    after("ready", READY_MS, () => fail("ready"));
  }

  function download() {
    if (fetching) return;
    fetching = true;
    if (!nonce) after("hello", READY_MS, () => fail("hello"));
    const t0 = performance.now();
    api
      .call("GET", `${base}deck`, {
        file: true,
        as: "blob",
        signal: abort.signal,
        timeout: DECK_MS,
      })
      .then(async (res) => {
        if (dead) return;
        if (!res.ok) return fail(res.status === 404 ? "unavailable" : "fetch");
        bytes = await res.value.arrayBuffer();
        fetchMs = performance.now() - t0;
        sendDeck();
      })
      .catch(() => fail("fetch"));
  }

  /** Where the player should be, in its own numbers. */
  const want = () => {
    const w = /** @type {{page: number, step: number}} */ (wanted);
    return { ...toPlayer(pages, w.page, w.step), page: w.page };
  };

  /** Whether one `next()` lands on the wanted place: the next build of the slide shown, or the next page from the last build. */
  function playable() {
    if (!cur || cur.transition) return false;
    const w = want();
    if (cur.slide === w.slide) return w.step === cur.step + 1;
    const at = fromPlayer(pages, cur.slide, cur.step);
    return !!at && at.step === at.steps && w.page === at.page + 1 && w.step === (pages[w.page - 1]?.auto ?? 0);
  }

  function send(/** @type {"play" | "seek"} */ how) {
    const w = want();
    seq += 1;
    inflight = { seq, how };
    tried[how] = true;
    post({ t: "go", nonce, seq, how, slide: w.slide, step: w.step });
    after("ack", ACK_MS, () => fail("ack"));
  }

  let settling = false;
  function calm() {
    stop("settle");
    settling = false;
  }

  /** Brings the player to the wanted place: one animated move when it is one build or page away, else a seek; a seek that misses ends the frame. */
  function pump() {
    if (!ready || dead || inflight || !wanted) return;
    const w = want();
    if (cur && cur.slide === w.slide && cur.step === w.step) {
      const shown = fromPlayer(pages, cur.slide, cur.step);
      const key = JSON.stringify([shown, cur.running]);
      if (shown && key !== emitted) {
        emitted = key;
        handle.onState?.({ ...shown, running: cur.running });
      }
      calm();
      return;
    }
    // A slide change still playing is left to finish, once.
    if (cur?.transition && cur.slide === w.slide && !tried.waited) {
      // Armed once: a player that keeps posting while it plays must not push the deadline back.
      if (!settling) {
        settling = true;
        after("settle", SETTLE_MS, () => {
          settling = false;
          tried.waited = true;
          pump();
        });
      }
      return;
    }
    calm();
    if (tried.seek) return fail("stuck");
    send(!tried.play && !still() && playable() ? "play" : "seek");
  }

  /** @param {NonNullable<ReturnType<typeof parse>>} m */
  function onFrame(m) {
    if (m.t === "hello") {
      if (nonce) return;
      nonce = m.nonce;
      stop("hello");
      sendDeck();
      return;
    }
    if (m.nonce !== nonce) return;
    if (m.t === "error") return fail("error");
    if (m.t === "ready") {
      if (!posted || ready) return;
      const verdict = check(timing, m);
      if (!verdict.ok) return fail(verdict.reason);
      pages = verdict.pages;
      ready = true;
      stop("ready");
      handle.onReady?.({
        ms: {
          fetch: fetchMs,
          ...m.ms,
          total: fetchMs + m.ms.load + m.ms.convert + m.ms.mount,
        },
        slides: m.slides,
      });
      return pump();
    }
    if (m.t === "state") {
      if (!ready || m.seq > seq || m.seq < applied) return;
      applied = m.seq;
      cur = {
        slide: m.slide,
        step: m.step,
        running: m.running,
        transition: m.transition,
      };
      if (inflight && m.seq === inflight.seq) {
        stop("ack");
        const how = inflight.how;
        inflight = null;
        // Reduced motion: a seek is the path with no movement, so a player still running after one cannot be made still.
        if (how === "seek" && still() && m.running) return fail("motion");
      }
      pump();
    }
  }

  /** @param {MessageEvent} e */
  function onMessage(e) {
    if (dead || e.source !== frame.contentWindow || e.origin !== "null") return;
    const m = parse(e.data);
    if (m) onFrame(m);
  }

  /** @type {Handle["go"]} */
  function go(page, step) {
    const at = resolve(pages, page, step);
    if (!wanted || wanted.page !== at.page || wanted.step !== at.step)
      tried = { play: false, seek: false, waited: false };
    calm();
    wanted = { page: at.page, step: at.step };
    if (!dead) {
      download();
      pump();
    }
    return at;
  }

  globalThis.addEventListener("message", onMessage);
  frame.addEventListener("load", () => {
    loads += 1;
    if (loads > 1) fail("navigated");
  });
  host.append(frame);
  return handle;
}
