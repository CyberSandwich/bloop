// `fit.html?states=<prefix,...>&sizes=<WxH,...>&proto=<name>`: every gallery state at every size, each in an iframe of exactly that
// size, measured from here (same origin). The result is the table, `<pre id=json>` and `window.fitResult`.
// Keep the tab in front: a hidden tab never reports a page as settled, and its cells read `unsettled`.
import { PATHS, STATES } from "./fixtures.js";
import { parseSize, SIZES } from "./sizes.js";

/** The pinned clock every state loads with (metrics.js `?now=`). */
const NOW = 1_800_000_000_000;
const AT_ONCE = 12;
const POLL_MS = 300;
/** All frames share this thread: a busy one answers late, and a dropped answer would never settle. */
const ANSWER_MS = 3000;
const GIVE_UP_MS = 30_000;
/** A sign-in state with steps runs a real Turnstile check, which the ready signal does not see. */
const TURNSTILE_MS = 10_000;
const TAP = 44;
const KIOSK = new Set(["s", "signin"]);
const TARGETS = "a, button, input, select, textarea, [role=button], [tabindex]";
const NATIVE = "a, button, input, select, textarea, [role=button]";

const query = new URLSearchParams(location.search);
const listed = (/** @type {string} */ name, /** @type {string[]} */ fallback) =>
  query.get(name)?.split(",").filter(Boolean) ?? fallback;
const prefixes = listed("states", ["s-", "auth-"]);
const states = STATES.filter((s) => prefixes.some((p) => s.id.startsWith(p)));
const proto = query.get("proto");
const sizes = listed("sizes", SIZES).filter((s) => parseSize(s));

const info = /** @type {HTMLElement} */ (document.getElementById("info"));
const grid = /** @type {HTMLTableElement} */ (document.getElementById("grid"));
const stage = /** @type {HTMLElement} */ (document.getElementById("stage"));

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
  body { margin: 0; padding: 8px; font-size: 13px; }
  table { border-collapse: collapse; background: #fff; }
  th, td { border: 1px solid #888; padding: 2px 6px; white-space: nowrap; }
  th { text-align: left; }
  td[data-r=pass] { background: #9d9; }
  td[data-r=warn] { background: #fd7; }
  td[data-r=fail] { background: #f88; }
  pre { white-space: pre-wrap; }
  #stage { position: fixed; inset: 0; overflow: hidden; z-index: -1; pointer-events: none; }
  #stage iframe { position: absolute; top: 0; left: 0; border: 0; }
`);
document.adoptedStyleSheets = [sheet];

const sleep = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));

/** metrics.js answers a framing page with its rows and whether it has finished arriving. */
const answers = new Map();
addEventListener("message", (e) => answers.get(e.source)?.(e.data));

/** Waits until two ready answers in a row agree; false if that never happens. */
async function settle(/** @type {Window} */ win, /** @type {number} */ least) {
  const start = performance.now();
  let last = "";
  while (performance.now() - start < GIVE_UP_MS) {
    await sleep(POLL_MS);
    const answer = new Promise((done) => {
      answers.set(win, done);
      setTimeout(done, ANSWER_MS);
    });
    win.postMessage("parity-measure", location.origin);
    const data = /** @type {any} */ (await answer);
    const rows = data?.ready ? JSON.stringify(data.parity) : "";
    if (rows && rows === last && performance.now() - start >= least) return true;
    last = rows;
  }
  return false;
}

/** A short name for an element in a report. */
const named = (/** @type {Element} */ el) => {
  const id = el.id ? `#${el.id}` : "";
  const cls = !id && el.classList.length ? `.${[...el.classList].join(".")}` : "";
  const text = (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 24);
  return `${el.localName}${id}${cls}${text ? ` "${text}"` : ""}`;
};

/** The box of an element a person can see, or null: hidden, screen-reader-only or wholly off the page's start. */
function seen(/** @type {Element} */ el) {
  if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1 && r.right > 0 && r.bottom > 0 ? r : null;
}

/** A link among words is held to its line, not to a button's size (WCAG 2.5.8, inline). */
const inSentence = (/** @type {Element} */ el) => {
  const words = (/** @type {Element | null | undefined} */ e) => (e?.textContent ?? "").replace(/\s+/g, "").length;
  return el.localName === "a" && words(el.closest("p")) > words(el);
};

/** The four checks on a settled page. */
function measure(/** @type {Window} */ win, /** @type {string} */ surface, /** @type {number} */ width) {
  const doc = win.document;
  /** @type {Record<string, string[]>} */
  const fails = {};
  /** @type {Record<string, string[]>} */
  const warns = {};
  const add = (/** @type {Record<string, string[]>} */ to, /** @type {string} */ check, /** @type {string} */ what) => {
    to[check] ??= [];
    to[check].push(what);
  };

  const root = /** @type {Element} */ (doc.scrollingElement);
  if (KIOSK.has(surface) && (root.scrollWidth > win.innerWidth + 1 || root.scrollHeight > win.innerHeight + 1))
    add(fails, "scroll", `page is ${root.scrollWidth}×${root.scrollHeight}`);

  // Under a modal dialog the rest of the page takes no tap.
  const scope = doc.querySelector("dialog:modal") ?? doc;
  const targets = [];
  for (const el of scope.querySelectorAll(TARGETS)) {
    if (el.closest("[inert]") || (!el.matches(NATIVE) && el.getAttribute("tabindex") === "-1")) continue;
    const r = seen(el);
    if (r) targets.push({ el, r });
  }
  for (const [i, a] of targets.entries()) {
    for (const b of targets.slice(i + 1)) {
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (w > 0.5 && h > 0.5)
        // A toast floats over the page by design.
        add(
          a.el.closest(".toast") || b.el.closest(".toast") ? warns : fails,
          "overlap",
          `${named(a.el)} x ${named(b.el)} (${Math.round(w)}×${Math.round(h)})`,
        );
    }
    if (!inSentence(a.el) && (a.r.width < TAP - 0.5 || a.r.height < TAP - 0.5))
      add(width >= 1024 ? warns : fails, "tap", `${named(a.el)} ${Math.round(a.r.width)}×${Math.round(a.r.height)}`);
  }

  for (const el of doc.body.querySelectorAll("*")) {
    if (!el.textContent?.trim() || el.clientWidth <= 1 || el.clientHeight <= 1) continue;
    const style = win.getComputedStyle(el);
    const x = /hidden|clip/.test(style.overflowX) && el.scrollWidth - el.clientWidth > 1;
    const y = /hidden|clip/.test(style.overflowY) && el.scrollHeight - el.clientHeight > 1;
    if ((x || y) && seen(el))
      add(
        fails,
        "clipped",
        `${named(el)} ${el.scrollWidth}×${el.scrollHeight} in ${el.clientWidth}×${el.clientHeight}`,
      );
  }
  return { fails, warns };
}

async function run(/** @type {(typeof states)[number]} */ state, /** @type {string} */ size) {
  const { w, h } = /** @type {{w: number, h: number}} */ (parseSize(size));
  const frame = document.createElement("iframe");
  frame.style.width = `${w}px`;
  frame.style.height = `${h}px`;
  const extra = `${state.search ? `&${state.search}` : ""}${proto ? `&proto=${encodeURIComponent(proto)}` : ""}`;
  const loaded = new Promise((done) => frame.addEventListener("load", done, { once: true }));
  frame.src = `${PATHS[state.surface]}?state=${state.id}${extra}&now=${NOW}&motion=reduce`;
  stage.append(frame);
  try {
    await Promise.race([loaded, sleep(GIVE_UP_MS)]);
    const win = /** @type {Window} */ (frame.contentWindow);
    const signin = state.id.startsWith("auth-") && state.steps?.length;
    const settled = await settle(win, signin ? TURNSTILE_MS : 0);
    const { fails, warns } = measure(win, state.surface, w);
    answers.delete(win);
    return { state: state.id, size, settled, fails, warns };
  } catch (error) {
    return { state: state.id, size, settled: false, fails: { error: [String(error)] }, warns: {} };
  } finally {
    frame.remove();
  }
}

const head = grid.createTHead().insertRow();
for (const text of ["state", ...sizes]) head.append(Object.assign(document.createElement("th"), { textContent: text }));
const body = grid.createTBody();
const jobs = [];
for (const state of states) {
  const row = body.insertRow();
  row.append(Object.assign(document.createElement("th"), { textContent: state.id }));
  for (const size of sizes) jobs.push({ state, size, cell: row.insertCell() });
}

const results = new Array(jobs.length);
let next = 0;
let done = 0;
async function worker() {
  while (next < jobs.length) {
    const at = next++;
    const { state, size, cell } = /** @type {(typeof jobs)[number]} */ (jobs[at]);
    const result = await run(state, size);
    results[at] = result;
    const failed = Object.keys(result.fails);
    // A page that never settled was not judged, so it cannot read green.
    cell.dataset.r = failed.length ? "fail" : Object.keys(result.warns).length || !result.settled ? "warn" : "pass";
    cell.textContent = [...failed, ...(result.settled ? [] : ["unsettled"])].join(" ") || "ok";
    cell.title = Object.entries({ ...result.warns, ...result.fails })
      .map(([check, what]) => `${check}: ${what.join("; ")}`)
      .join("\n");
    info.textContent = `${++done} of ${jobs.length}`;
  }
}

info.textContent = `0 of ${jobs.length}`;
await Promise.all(Array.from({ length: AT_ONCE }, worker));
const result = { now: NOW, states: states.map((s) => s.id), sizes, results };
/** @type {HTMLElement} */ (document.getElementById("json")).textContent = JSON.stringify(result);
Object.assign(window, { fitResult: result });
info.textContent = `Done: ${results.filter((r) => Object.keys(r.fails).length).length} of ${jobs.length} red`;
