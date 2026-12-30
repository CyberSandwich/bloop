// `fit.html?states=<prefix,...>&sizes=<WxH,...>&proto=<name>`: every gallery state at every size, each in an iframe of exactly that
// size, measured from here (same origin). The result is the table, `<pre id=json>` and `window.fitResult`.
// `&pages=<path,...>` sweeps pages that have no gallery state; with `pages` and no `states`, no gallery state runs.
// A prefix that matches no state runs nothing and says so. It passes only on `0 red, 0 unsettled`: a cell that never
// settled was not judged and fails. Keep the tab in front: while it is hidden the sweep waits.
// `&look=<name>` runs a named list of states (looks.js) instead; `&sheet` leaves every size standing side by side, scaled,
// under what was found: one state is one picture for a person to judge.
import { PATHS, STATES } from "./fixtures.js";
import { KNOWN, LOOKS } from "./looks.js";
import { measure, narrower, planted } from "./rules.js";
import { parseSize, SIZES, WHY } from "./sizes.js";

/** The pinned clock every state loads with (metrics.js `?now=`). */
const NOW = 1_800_000_000_000;
const AT_ONCE = 12;
const POLL_MS = 300;
/** All frames share this thread: a busy one answers late, and a dropped answer would never settle. */
const ANSWER_MS = 3000;
const GIVE_UP_MS = 30_000;
/** A sign-in state with steps runs a real Turnstile check, which the ready signal does not see. */
const TURNSTILE_MS = 10_000;
/** The width a sheet is laid out for; a narrower window scales it down. */
const SHEET_W = 1880;

const query = new URLSearchParams(location.search);
const listed = (/** @type {string} */ name, /** @type {string[]} */ fallback) =>
  query.get(name)?.split(",").filter(Boolean) ?? fallback;
const pages = listed("pages", []).map((path) => ({ id: path, surface: "page", path }));
const look = query.get("look");
const ids = look === null ? null : (LOOKS[look] ?? [look]);
const asked = ids ?? listed("states", pages.length ? [] : ["s-", "auth-"]);
const fits = (/** @type {string} */ id, /** @type {string} */ name) => (ids ? id === name : id.startsWith(name));
const unknown = asked.filter((name) => !STATES.some((s) => fits(s.id, name)));
const broken = planted();
const states =
  unknown.length || broken
    ? []
    : [...new Set(asked.flatMap((name) => STATES.filter((s) => fits(s.id, name)))), ...pages];
const sheeted = query.has("sheet");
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
  .sheet :is(#grid, #json) { display: none; }
  .sheet #stage { position: static; overflow: visible; display: flex; flex-wrap: wrap; align-items: end; gap: 12px 16px; }
  .sheet figure { margin: 0; }
  .sheet figcaption { width: 0; min-width: 100%; }
  .sheet figure > div { position: relative; overflow: hidden; outline: 1px solid #888; }
  .sheet #stage iframe { transform-origin: 0 0; }
`);
document.adoptedStyleSheets = [sheet];

document.body.classList.toggle("sheet", sheeted);

/** Where a size stands: on the stage, or on the sheet in a box of its own, scaled so that a row of phones or two rooms fit. */
function place(
  /** @type {HTMLIFrameElement} */ frame,
  /** @type {string} */ size,
  /** @type {number} */ w,
  /** @type {number} */ h,
) {
  if (!sheeted) return stage.append(frame);
  const scale = (Math.min(w, h) < 500 ? 0.62 : 0.4) * Math.min(1, document.documentElement.clientWidth / SHEET_W);
  const box = document.createElement("div");
  box.style.cssText = `width:${w * scale}px;height:${h * scale}px`;
  frame.style.transform = `scale(${scale})`;
  box.append(frame);
  const figure = document.createElement("figure");
  figure.append(
    Object.assign(document.createElement("figcaption"), { textContent: `${size} ${WHY[size] ?? ""}` }),
    box,
  );
  stage.append(figure);
}

/** The time the tab was in front: a hidden tab draws nothing, so its time counts toward no cell giving up. */
let away = 0;
let left = document.hidden ? performance.now() : 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) left = performance.now();
  else away += performance.now() - left;
});
const shownFor = () => (document.hidden ? left : performance.now()) - away;

const sleep = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));

/** metrics.js answers a framing page with its rows and whether it has finished arriving. */
const answers = new Map();
addEventListener("message", (e) => {
  const answer = answers.get(e.source);
  if (e.origin === location.origin && typeof answer === "function") answer(e.data);
});

/** Waits until two ready answers in a row agree; false if that never happens. */
async function settle(/** @type {Window} */ win, /** @type {number} */ least) {
  const start = shownFor();
  let last = "";
  while (shownFor() - start < GIVE_UP_MS) {
    await sleep(POLL_MS);
    const answer = new Promise((done) => {
      answers.set(win, done);
      setTimeout(done, ANSWER_MS);
    });
    win.postMessage("parity-measure", location.origin);
    const data = /** @type {any} */ (await answer);
    const rows = data?.ready ? JSON.stringify(data.parity) : "";
    if (rows && rows === last && shownFor() - start >= least) return true;
    last = rows;
  }
  return false;
}

/** A page with no state sends no ready signal: it is still once its fonts are in and its height holds for a second. */
async function still(/** @type {Window} */ win) {
  const start = shownFor();
  let last = 0;
  while (shownFor() - start < GIVE_UP_MS) {
    await sleep(1000);
    const doc = win.document;
    const drawn = !doc.hidden && doc.fonts.status === "loaded";
    const height = drawn ? /** @type {Element} */ (doc.scrollingElement).scrollHeight : 0;
    if (height && height === last) return true;
    last = height;
  }
  return false;
}

async function run(/** @type {(typeof states)[number]} */ state, /** @type {string} */ size) {
  const { w, h } = /** @type {{w: number, h: number}} */ (parseSize(size));
  const frame = document.createElement("iframe");
  frame.style.width = `${w}px`;
  frame.style.height = `${h}px`;
  const loaded = new Promise((done) => frame.addEventListener("load", () => done(true), { once: true }));
  if ("path" in state) {
    const url = new URL(state.path, location.href);
    if (proto) url.searchParams.set("proto", proto);
    frame.src = url.href;
  } else {
    const extra = `${state.search ? `&${state.search}` : ""}${proto ? `&proto=${encodeURIComponent(proto)}` : ""}`;
    frame.src = `${PATHS[state.surface]}?state=${state.id}${extra}&now=${NOW}&motion=reduce`;
  }
  place(frame, size, w, h);
  try {
    const arrived = await Promise.race([loaded, sleep(GIVE_UP_MS)]);
    const win = /** @type {Window} */ (frame.contentWindow);
    let settled;
    if ("path" in state) {
      // Before its load a frame holds a blank page, which is perfectly still.
      settled = Boolean(arrived) && (await still(win));
    } else {
      const turnstile = /^(?:auth|report)-/.test(state.id) && state.steps?.length;
      settled = await settle(win, turnstile ? TURNSTILE_MS : 0);
    }
    const { fails, warns, qr } = measure(win, state.surface, w);
    for (const [cells, rule, begins, why] of KNOWN) {
      const here = cells.includes(state.id) || cells.includes(`${state.id} ${size}`);
      const fair = here ? fails[rule]?.filter((what) => what.startsWith(begins)) : [];
      if (!fair?.length) continue;
      warns[rule] = [...(warns[rule] ?? []), ...fair.map((what) => `${what}, known: ${why}`)];
      fails[rule] = fails[rule]?.filter((what) => !fair.includes(what)) ?? [];
      if (!fails[rule].length) delete fails[rule];
    }
    // What gave way for the QR (screen-qr.js), for whoever reads the sheet.
    const give = win.document.querySelector("main")?.dataset.give?.split(" ").at(-1);
    // A wrong path still draws the not-found page, which would pass.
    const status = /** @type {any} */ (win.performance.getEntriesByType("navigation")[0])?.responseStatus;
    if (status >= 400) fails.status = [`HTTP ${status}`];
    answers.delete(win);
    return { state: state.id, size, settled, fails, warns, qr, give };
  } catch (error) {
    return { state: state.id, size, settled: false, fails: { error: [String(error)] }, warns: {} };
  } finally {
    if (!sheeted) frame.remove();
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
    const { state, size } = /** @type {(typeof jobs)[number]} */ (jobs[at]);
    const result = await run(state, size);
    results[at] = result;
    info.textContent = `${++done} of ${jobs.length}`;
  }
}

/** The table's cell for a result, or the words under its picture. */
function show(/** @type {number} */ at) {
  const { cell } = /** @type {(typeof jobs)[number]} */ (jobs[at]);
  const result = results[at];
  const failed = Object.keys(result.fails);
  // A page that never settled was not judged, so it fails.
  cell.dataset.r = failed.length || !result.settled ? "fail" : Object.keys(result.warns).length ? "warn" : "pass";
  cell.textContent = [...failed, ...(result.settled ? [] : ["unsettled"])].join(" ") || "ok";
  cell.title = Object.entries({ ...result.warns, ...result.fails })
    .map(([check, what]) => `${check}: ${what.join("; ")}`)
    .join("\n");
  // Frames went on the sheet in the order of the jobs.
  const said = [...(result.give ? [`gave ${result.give}`] : []), ...failed];
  if (sheeted && said.length) stage.children[at]?.querySelector("figcaption")?.append(`: ${said.join(", ")}`);
}

info.textContent = `0 of ${jobs.length}`;
await Promise.all(Array.from({ length: AT_ONCE }, worker));
// A busy machine can starve a frame of its time: one that never settled among the others is asked again alone.
for (const [at, { state, size }] of jobs.entries()) {
  if (!sheeted && !results[at].settled) results[at] = await run(state, size);
}
for (const state of states) narrower(results.filter((r) => r.state === state.id));
for (const at of jobs.keys()) show(at);
const result = broken
  ? { broken }
  : unknown.length
    ? { unknown }
    : { now: NOW, states: states.map((s) => s.id), sizes, results };
/** @type {HTMLElement} */ (document.getElementById("json")).textContent = JSON.stringify(result);
Object.assign(window, { fitResult: result });
const red = results.filter((r) => Object.keys(r.fails).length).length;
const unsettled = results.filter((r) => !r.settled).length;
info.textContent = broken
  ? `Nothing swept, a planted case failed: ${broken}`
  : unknown.length
    ? `No state starts with: ${unknown.join(", ")}`
    : `${sheeted ? `${states.map((s) => s.id)}. ` : ""}Done: ${states.length} states, ${red} red, ${unsettled} unsettled of ${jobs.length} cells`;
