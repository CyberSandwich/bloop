// The states of the card that scans a code, with a drawn camera in place of the phone's: a hand-held picture of a big screen,
// which the page's real reader reads.
import { qrMatrix, qrPath } from "../js/core/qr.js";
import { ok, refuse } from "./stubs.js";

const OURS = "HTTPS://BLOOP.HERE/A/K7MQ9X";
/** How long a hand takes to find the code. */
const FOUND_MS = 2500;

/** What the camera sees: a room's screen with a slide on it, and then a code. @param {string | null} code what the code says @param {number} [after] */
async function room(code, after = FOUND_MS) {
  const upright = innerHeight > innerWidth;
  const canvas = Object.assign(document.createElement("canvas"), {
    width: upright ? 720 : 1280,
    height: upright ? 1280 : 720,
  });
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
  const slide = Object.assign(new Image(), { src: "/img/demo-slide-1.webp" });
  await slide.decode().catch(() => {});
  const matrix = code ? qrMatrix(code) : [];
  const path = new Path2D(qrPath(matrix));
  const began = performance.now();
  const paint = () => {
    const at = performance.now() - began;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#57534c";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // The hand is never quite still.
    ctx.translate(canvas.width / 2 + Math.sin(at / 700) * 14, canvas.height / 2 + Math.cos(at / 900) * 10);
    ctx.rotate(0.04 + Math.sin(at / 1100) * 0.02);
    ctx.fillStyle = "#1d1c1a";
    ctx.fillRect(-342, -200, 684, 400);
    ctx.fillStyle = "#f4f3ef";
    ctx.fillRect(-330, -188, 660, 376);
    if (!code || at < after) return ctx.drawImage(slide, -330, -188, 660, 376);
    const side = 300 / matrix.length;
    ctx.translate(-150, -150);
    ctx.scale(side, side);
    ctx.fillStyle = "#111";
    ctx.fill(path);
  };
  paint();
  const stream = canvas.captureStream(15);
  const clock = setInterval(() => {
    if (stream.getTracks().every((track) => track.readyState === "ended")) clearInterval(clock);
    else paint();
  }, 66);
  return stream;
}

/** A phone's `navigator.mediaDevices`. @param {() => Promise<MediaStream>} getUserMedia */
const camera = (getUserMedia) => ({
  enumerateDevices: async () => [{ kind: "videoinput" }],
  getUserMedia,
});
const PRESS = [{ click: "[data-action=scan]" }];

/** @param {{phone: Function, claim: Function, phoneView: Function}} make */
export const scanStates = ({ phone, claim, phoneView }) => {
  const typed = (/** @type {string} */ id, /** @type {string} */ title, /** @type {object} */ more) => ({
    ...phone(id, title, phoneView({}), {
      api: {
        "POST /api/claim": () => refuse("auth_required", 401),
        "GET /api/me": () => ok({ source: "library", signedIn: false, launchMode: "open" }),
      },
    }),
    local: {},
    ...more,
  });
  return [
    typed("p-scan", "No code, with a camera: Scan Code reads the screen's code", { camera: camera(() => room(OURS)) }),
    typed("p-scan-looking", "Scan Code: the camera is on", { camera: camera(() => room(null)), steps: PRESS }),
    typed("p-scan-not-ours", "Scan Code: a code that is not Bloop's", {
      camera: camera(() => room("https://example.com/a?c=K7MQ9X", 0)),
      steps: PRESS,
    }),
    typed("p-scan-refused", "Scan Code: the camera is not allowed", {
      camera: camera(() => Promise.reject(new DOMException("", "NotAllowedError"))),
      steps: PRESS,
    }),
    {
      ...claim("p-scan-expired", "The code expired, with a camera", refuse("code_expired", 410)),
      camera: camera(() => room(OURS)),
    },
  ];
};
