// Smoke test of a deployed origin; exits 1 on any miss. After a deploy: `node tools/live-check.mjs https://bloop.here`.
// Checks: health, the security headers of src/worker/headers.ts, the landing, screen and phone pages, and one demo
// pairing round trip (screen shows a code, the phone claims it, lists files and approves one). The screen is ended
// on every path. In the sandbox Node needs NODE_USE_ENV_PROXY=1.
import { BASE_HEADERS, CSP } from "../src/worker/headers.ts";

const origin = (process.argv[2] ?? "").replace(/\/$/, "");
if (!origin.startsWith("http")) {
  console.error("usage: node tools/live-check.mjs <origin>");
  process.exit(64);
}
/** @type {string[]} */
const misses = [];
const miss = (/** @type {string} */ what) => misses.push(what);
const JSON_HEADERS = { Origin: origin, "Content-Type": "application/json" };

/** One request; `data` is the parsed JSON body or null. @param {string} method @param {string} path
 * @param {Record<string, string>} [headers] @param {string | null} [body]
 * @returns {Promise<{ status: number, headers: Headers, data: any }>} */
async function send(method, path, headers = JSON_HEADERS, body = null) {
  const res = await fetch(origin + path, { method, headers, body, signal: AbortSignal.timeout(15_000) });
  return { status: res.status, headers: res.headers, data: await res.json().catch(() => null) };
}

/** The screen's socket, said hello to with its sid, until it shows a pairing code.
 * @param {string} sid @returns {Promise<{ code: string, close: () => void }>} */
function screenCode(sid) {
  const url = `${origin.replace(/^http/, "ws")}/api/screen/ws?ref=${sid.split(".")[0]}`;
  const ws = new WebSocket(url, /** @type {any} */ ({ headers: { Origin: origin } }));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no pairing code in 10 s")), 10_000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ v: 1, t: "hello", sid })));
    ws.addEventListener("error", () => reject(new Error("screen socket refused")));
    ws.addEventListener("message", (e) => {
      const code = JSON.parse(String(e.data)).view?.code?.code;
      if (!code) return;
      clearTimeout(timer);
      resolve({ code, close: () => ws.close() });
    });
  });
}

async function pair() {
  const created = await send("POST", "/api/screens", JSON_HEADERS, JSON.stringify({ mode: "demo" }));
  if (created.status !== 201) return miss(`screen create answered ${created.status}`);
  const sid = String(created.data.sid);
  /** @type {{ close: () => void } | undefined} */
  let socket;
  try {
    const screen = await screenCode(sid);
    socket = screen;
    const claimed = await send("POST", "/api/claim", JSON_HEADERS, JSON.stringify({ code: screen.code }));
    if (claimed.status !== 200) return miss(`claim answered ${claimed.status}`);
    const auth = { ...JSON_HEADERS, Authorization: `Bearer ${claimed.data.pid}` };
    const files = await send("GET", "/api/files", auth);
    const id = files.data?.items?.[0]?.id;
    if (!id) return miss(`file list answered ${files.status} with no file`);
    const approved = await send("POST", "/api/approve", auth, JSON.stringify({ ids: [id] }));
    if (approved.status !== 200) miss(`approve answered ${approved.status}`);
  } finally {
    socket?.close();
    await send("POST", "/api/screen/end", { ...JSON_HEADERS, Authorization: `Bearer ${sid}` }, "{}").catch(() => {});
  }
}

const NONE = { status: 0, headers: new Headers(), data: null };
const health = await send("GET", "/api/health").catch(() => NONE);
if (health.status !== 200) miss(`/api/health answered ${health.status}`);
for (const [path, policy] of /** @type {const} */ ([
  ["/", "landing"],
  ["/s", "screen"],
  ["/a", "app"],
])) {
  const res = await send("GET", path, {}).catch(() => NONE);
  if (res.status !== 200) miss(`${path} answered ${res.status}`);
  for (const [name, value] of Object.entries(BASE_HEADERS))
    if (name !== "Permissions-Policy" && res.headers.get(name) !== value) miss(`${path}: ${name} is not "${value}"`);
  const csp = res.headers.get("Content-Security-Policy");
  if (!csp?.includes("frame-ancestors 'none'")) miss(`${path}: no Content-Security-Policy`);
  else if (path === "/" && csp !== CSP[policy]) miss("/: Content-Security-Policy differs from src/worker/headers.ts");
}
/** A hashed image of the landing keeps its immutable cache; a miss under the same rule is a 404 without it. */
async function hashedImages() {
  const landing = await (await fetch(`${origin}/`, { signal: AbortSignal.timeout(15_000) })).text();
  const real = landing.match(/\/img\/[\w-]+\.[0-9a-f]{8}\.\w+/)?.[0];
  if (!real) return miss("the landing names no hashed /img file");
  const hit = await fetch(origin + real, { signal: AbortSignal.timeout(15_000) });
  if (hit.status !== 200 || !hit.headers.get("Cache-Control")?.includes("immutable"))
    miss(`${real} is not 200 immutable`);
  const gone = await fetch(`${origin}/img/nothing.0123456789ab.avif`, { signal: AbortSignal.timeout(15_000) });
  if (gone.status !== 404 || gone.headers.get("Cache-Control")?.includes("immutable"))
    miss(`a missing hashed /img answered ${gone.status} with cache-control ${gone.headers.get("Cache-Control")}`);
}
await hashedImages().catch((e) => miss(`hashed images: ${e.message}`));
await pair().catch((e) => miss(`pairing: ${e.message}`));
for (const m of misses) console.error(`live-check: ${m}`);
console.log(`live-check: ${origin}, ${misses.length} misses`);
process.exit(misses.length ? 1 : 0);
