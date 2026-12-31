// The phone's camera as a reader of QR codes: it is on only while a page in view asks for it, and what it sees stays on the
// phone. Its picture goes to a video of the caller's; what its codes say goes to the caller, which trusts none of it.

/** The pause between two looks: about 8 a second, and never one before the last is done. */
const PAUSE_MS = 120;
/** The longest side of what is looked at, px: a code is read from about 100 px across. */
const SIDE = 960;
/** The back camera, larger than what is looked at only where it has nothing smaller. */
const WANT = { audio: false, video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } } };
/** A code that says BLOOP, a row a number: a browser's own reader is used only where it reads this one. */
const TRIAL =
  "18rr3 mvr5 wq59 wqjh worh mudd 18prz 64g 12cld atsh 11wpr 3lzc ur0r 3s6 18lx3 mwu0 wt4d ws9k wojz mxue 18rgm";

/** @typedef {(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D) => Promise<string[]>} Read the texts of the codes in a picture */

/** A canvas and its pen. @returns {[HTMLCanvasElement, CanvasRenderingContext2D]} */
function sheet() {
  const canvas = document.createElement("canvas");
  return [canvas, /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d", { willReadFrequently: true }))];
}

/** The browser's own reader, or null: some have one that reads no QR code, fails, or waits for a part of the system. @returns {Promise<Read | null>} */
async function builtIn() {
  const Detector = /** @type {any} */ (globalThis).BarcodeDetector;
  try {
    if (!(await Detector?.getSupportedFormats())?.includes("qr_code")) return null;
    const detector = new Detector({ formats: ["qr_code"] });
    /** @type {Read} */
    const read = async (canvas) =>
      (await detector.detect(canvas)).map((/** @type {{rawValue: string}} */ it) => it.rawValue);
    const [canvas, ctx] = sheet();
    canvas.width = canvas.height = 145;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 145, 145);
    ctx.fillStyle = "#000";
    for (const [y, row] of TRIAL.split(" ").entries())
      for (const [x, dark] of [...Number.parseInt(row, 36).toString(2).padStart(21, "0")].entries())
        if (dark === "1") ctx.fillRect(20 + x * 5, 20 + y * 5, 5, 5);
    return (await read(canvas, ctx))[0] === "BLOOP" ? read : null;
  } catch {
    return null;
  }
}

/** Ours, loaded where the browser has none. @returns {Promise<Read>} */
async function own() {
  const { decodeQR } = await import("../vendor/qr-2a16f699/qr.js");
  return async (canvas, ctx) => {
    try {
      return [decodeQR(ctx.getImageData(0, 0, canvas.width, canvas.height))];
    } catch {
      // It throws where it finds none.
      return [];
    }
  };
}

/**
 * Asks for the camera and looks until `stop`: off while the page is hidden, on again as it is back.
 * @param {{video: HTMLVideoElement, texts: (texts: string[]) => void, failed: (why: "refused" | "failed" | "unread") => void}} io
 *   `unread`: the reader did not load
 * @returns {{stop: () => void}}
 */
export function openCamera({ video, texts, failed }) {
  const over = new AbortController();
  const { signal } = over;
  let asking = false;
  /** @type {MediaStream | null} */
  let stream = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let next;
  /** @type {Read | null} */
  let read = null;
  const [canvas, ctx] = sheet();

  const end = (/** @type {MediaStream | null} */ s) => {
    for (const track of s?.getTracks() ?? []) track.stop();
  };
  function rest() {
    clearTimeout(next);
    end(stream);
    stream = null;
    video.srcObject = null;
  }
  function stop() {
    over.abort();
    rest();
  }
  const fail = (/** @type {Parameters<typeof failed>[0]} */ why) => {
    stop();
    failed(why);
  };

  async function start() {
    if (asking || stream || signal.aborted || document.hidden) return;
    asking = true;
    /** @type {MediaStream | null} */
    let got = null;
    let why = "";
    try {
      got = await navigator.mediaDevices.getUserMedia(WANT);
    } catch (e) {
      why = e instanceof Error || e instanceof DOMException ? e.name : "";
    }
    asking = false;
    // Allowed after the page was left, hidden or canceled: nothing sees that the camera is on.
    if (signal.aborted || document.hidden) return end(got);
    if (!got) return fail(why === "NotAllowedError" || why === "SecurityError" ? "refused" : "failed");
    stream = got;
    // Unplugged, or taken by another app. A track this page stops itself says nothing.
    for (const track of got.getTracks())
      track.addEventListener("ended", () => stream === got && fail("failed"), { signal });
    video.srcObject = got;
    video.play().catch(() => {});
    try {
      read ??= (await builtIn()) ?? (await own());
    } catch {
      if (stream === got) fail("unread");
      return;
    }
    await look(got);
  }

  /** What the video shows of the picture, and no more: what is read is what is seen. */
  function draw() {
    const { videoWidth: w, videoHeight: h, clientWidth, clientHeight } = video;
    const wide = clientWidth / clientHeight || 1;
    const [sw, sh] = [Math.min(w, h * wide), Math.min(h, w / wide)];
    const small = Math.min(1, SIDE / Math.max(sw, sh));
    const [dw, dh] = [Math.round(sw * small), Math.round(sh * small)];
    if (canvas.width !== dw) canvas.width = dw;
    if (canvas.height !== dh) canvas.height = dh;
    ctx.drawImage(video, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, dw, dh);
  }

  async function look(/** @type {MediaStream} */ got) {
    if (stream !== got) return;
    if (read && video.readyState >= 2 && video.videoWidth) {
      draw();
      /** @type {string[]} */
      let found = [];
      try {
        found = await read(canvas, ctx);
      } catch {
        // The browser's own gave up on the way: ours takes over.
        read = await own().catch(() => null);
        if (!read && stream === got) return fail("unread");
      }
      // Stopped while it was read: nothing more is said.
      if (stream !== got) return;
      if (found.length) texts(found);
    }
    if (stream === got) next = setTimeout(look, PAUSE_MS, got);
  }

  document.addEventListener("visibilitychange", () => (document.hidden ? rest() : void start()), { signal });
  addEventListener("pagehide", stop, { signal });
  void start();
  return { stop };
}
