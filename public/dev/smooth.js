// `fit?smooth=<state>`: presses each button of a state, and each row that opens, and measures frame by frame what moves
// farthest: on, off, and five times fast. `&press=<words>` takes only those whose name has them, `&size=<WxH>` another
// window, `&ease=<curve>` plays every motion by script on another curve (a planted fault). The tab must be in front: a
// hidden one draws no frame. Red: `late` (nothing moved in the first START_MS), `jump` (too much of the way in one frame),
// `creep` (hardly under way after EARLY_MS), `gap` (too long between two frames), `heavy` (script and layout of its middle frame over
// WORK_MS, so a busy Mac alone is not red), `lost` (after five presses FAST_MS apart it stands as after four). What only comes or goes is not measured.
// WORK_MS is a quarter of a slow phone's frame and 1 ms for a busy Mac (today's fold: 4.3 at a load of 35), an ESTIMATE: a page cannot slow its own processor, so what a slow phone does
// stays unproven here; the browser test slows it for real.
// The limits come from the folder's fold before a602c907 (64% in its first frame, 1% in 70 ms as it closed) and after (7 to 13%).
import { buttons, framed, named, sleep, tap } from "./controls.js";
import { STATES } from "./fixtures.js";
import { parseSize } from "./sizes.js";

const START_MS = 50;
const JUMP = 0.3;
const EARLY_MS = 80;
const CREEP = 0.08;
const GAP_MS = 34;
const WORK_MS = 5;
const FAST_MS = 90;
const WATCH_MS = 900;
const REST_MS = 200;
/** Less than this is no motion, px. */
const LEAST = 6;

/** @typedef {{t: number, at: number, work: number}} Frame `at`: the measure that is watched, px */
/** What is pressed: a row that opens in place is no button. */
const PRESSED = "button, [role=button], [aria-expanded]";

const middle = (/** @type {number[]} */ all) => all.sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;

/** What a run of frames did wrong. @param {Frame[]} frames @returns {string[][]} */
function judge(frames) {
  const [first, last] = [frames[0], frames.at(-1)];
  if (!first || !last) return [];
  const all = Math.abs(last.at - first.at);
  const wrong = [];
  const moved = frames.findIndex((f) => Math.abs(f.at - first.at) > Math.max(0.5, all * 0.003));
  if (all < LEAST || moved < 0) return [];
  // From the first frame that moves to the one that is there.
  const end = frames.findIndex((f) => Math.abs(f.at - last.at) <= Math.max(0.5, all * 0.003));
  const run = frames.slice(moved - 1, end + 1);
  const share = (/** @type {Frame} */ f) => Math.abs(f.at - first.at) / all;
  const start = /** @type {Frame} */ (frames[moved]).t;
  if (start > START_MS) wrong.push(["late", `first moves after ${Math.round(start)} ms`]);
  // One step is no motion but a change at once: that is fair.
  if (run.length > 2) {
    const steps = run.slice(1).map((f, i) => Math.abs(f.at - /** @type {Frame} */ (run[i]).at) / all);
    const most = Math.max(...steps);
    if (most > JUMP)
      wrong.push(["jump", `${Math.round(most * 100)}% of the way in one frame, the ${steps.indexOf(most) + 1}.`]);
    const early = frames.filter((f) => f.t <= EARLY_MS).at(-1);
    if (early && share(early) < CREEP) wrong.push(["creep", `${Math.round(share(early) * 100)}% after ${EARLY_MS} ms`]);
    const gaps = run.slice(1).map((f, i) => f.t - /** @type {Frame} */ (run[i]).t);
    if (Math.max(...gaps) > GAP_MS) wrong.push(["gap", `${Math.round(Math.max(...gaps))} ms between two frames`]);
  }
  const usual = middle(run.slice(1).map((f) => f.work));
  if (usual > WORK_MS) wrong.push(["heavy", `${usual.toFixed(1)} ms of work in the usual frame (estimate)`]);
  return wrong;
}

/** More than one step: a page that is another at once moves nothing. @param {Frame[]} frames */
const isMotion = (frames) => new Set(frames.map((f) => Math.round(f.at))).size > 2;

/** Frames of 8 ms along a curve, for the planted cases. @param {(p: number) => number} curve @param {number} [ms] @param {number} [wait] */
const drawn = (curve, ms = 220, wait = 0) =>
  Array.from({ length: 60 }, (_, i) => ({
    t: i * 8,
    at: 200 * curve(Math.min(1, Math.max(0, i * 8 - wait) / ms)),
    work: 1,
  }));

function planted() {
  const even = (/** @type {number} */ p) => 1 - (1 - p) ** 2;
  const cases = /** @type {[string, Frame[]][]} */ ([
    ["", drawn(even)],
    // The fold before a602c907: opened by a spring's curve, shut by the same one backward.
    ["jump", drawn((p) => (p ? 1 - 0.36 * (1 - p) ** 3 : 0))],
    ["creep", drawn((p) => p ** 6)],
    ["late", drawn(even, 220, 70)],
    ["gap", drawn(even).filter((f) => f.t < 40 || f.t > 90)],
    ["heavy", drawn(even).map((f) => ({ ...f, work: 6 }))],
  ]);
  const failed = cases.filter(([want, frames]) => {
    const got = judge(frames).map(([rule]) => rule);
    return want ? !got.includes(want) : got.length;
  });
  return failed.length ? `planted cases failed: ${failed.map(([want]) => want || "even").join(", ")}` : "";
}

/** Where all that a page shows stands. @param {Element[]} all */
const stand = (all) =>
  all.map((el) => {
    const r = el.getBoundingClientRect();
    return r.width || r.height ? [r.left, r.top, r.width, r.height] : null;
  });

/** A run of frames in a few words, so that a pass says what it passed on. @param {Frame[]} frames */
function told(frames) {
  const all = Number(frames.at(-1)?.at) - Number(frames[0]?.at);
  const steps = frames.slice(1).map((f, i) => Math.abs(f.at - Number(frames[i]?.at)));
  const moving = steps.filter((d) => d > 0.1).length;
  const most = all ? Math.round((Math.max(...steps) / Math.abs(all)) * 100) : 0;
  return `${Math.round(all)} px in ${moving} ${moving === 1 ? "step, no motion" : `frames, ${most}% at the most in one`}`;
}

/** Which of a page's elements goes farthest, and in which measure. @param {ReturnType<typeof stand>} a @param {ReturnType<typeof stand>} b */
function farthest(a, b) {
  let most = { n: -1, i: 0, d: LEAST };
  for (const [n, from] of a.entries())
    for (const [i, at] of (b[n] ? (from ?? []) : []).entries()) {
      const d = Math.abs(Number(b[n]?.[i]) - at);
      if (d > most.d) most = { n, i, d };
    }
  return most.n < 0 ? null : most;
}

/** The element itself, or what a row drawn anew has in its place. @param {Element} el @param {Document} doc */
function heir(el, doc) {
  const row = /** @type {HTMLElement | null} */ (el.isConnected ? null : el.closest("[data-id]"));
  if (!row) return el;
  const part = el === row ? "" : ` ${el.localName}${el.classList[0] ? `.${CSS.escape(el.classList[0])}` : ""}`;
  return doc.querySelector(`[data-id="${CSS.escape(row.dataset.id ?? "")}"]${part}`) ?? el;
}

/** Watches `el`'s one measure, a frame at a time; `work` is what a frame costs over the page at rest. @param {Window} win @param {Element} el @param {number} i @param {() => void} act */
async function watch(win, el, i, act) {
  const read = () => {
    const r = heir(el, win.document).getBoundingClientRect();
    return [r.left, r.top, r.width, r.height][i] ?? 0;
  };
  /** @type {Frame[]} */
  const frames = [];
  const { port1, port2 } = new MessageChannel();
  /** @type {{f: Frame, from: number}[]} */
  const open = [];
  // Comes once the frame's script, style, layout and paint are done.
  port1.onmessage = () => {
    const it = open.shift();
    if (it) it.f.work = performance.now() - it.from;
  };
  let began = performance.now();
  const until = (/** @type {number} */ end) =>
    new Promise((done) => {
      const step = () => {
        const from = performance.now();
        const f = { t: from - began, at: read(), work: 0 };
        frames.push(f);
        open.push({ f, from });
        port2.postMessage(0);
        if (f.t < end) win.requestAnimationFrame(step);
        else done(null);
      };
      win.requestAnimationFrame(step);
    });
  await until(REST_MS);
  const rest = middle(frames.splice(0).map((f) => f.work));
  began = performance.now();
  frames.push({ t: 0, at: read(), work: 0 });
  act();
  await until(WATCH_MS);
  await sleep(0);
  for (const f of frames) f.work = Math.max(0, f.work - rest);
  return frames;
}

const query = new URLSearchParams(location.search);
const info = /** @type {HTMLElement} */ (document.getElementById("info"));
const out = /** @type {HTMLElement} */ (document.getElementById("json"));

/** Before a page's own scripts: it is told that motion is wanted, and plays what it moves on the planted curve. @param {any} win */
function moving(win) {
  const ease = query.get("ease");
  const animate = win.Element.prototype.animate;
  if (ease)
    win.Element.prototype.animate = function (/** @type {any} */ frames, /** @type {any} */ opts) {
      return animate.call(this, frames, { ...opts, easing: ease });
    };
  const ask = win.matchMedia.bind(win);
  win.matchMedia = (/** @type {string} */ q) =>
    /prefers-reduced-motion/.test(q) ? ask(/reduce/.test(q) ? "not all" : "all") : ask(q);
}

async function run() {
  const fault = planted();
  const state = STATES.find((s) => s.id === query.get("smooth"));
  const hidden = document.hidden ? "This tab is hidden, so no frame is drawn: nothing measured" : "";
  if (fault || hidden || !state) {
    info.textContent = fault || hidden || `No state ${query.get("smooth")}`;
    return;
  }
  const { w, h } = parseSize(query.get("size") ?? "") ?? { w: 1280, h: 720 };
  const words = (query.get("press") ?? "").toLowerCase();
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const page = async () => {
    const frame = await framed(state, { w, h }, document.body, { first: moving });
    const doc = /** @type {Document} */ (frame.contentDocument);
    const find = (/** @type {string} */ name) => buttons(doc, PRESSED).find((el) => named(el) === name);
    return { frame, doc, find, all: [...doc.body.querySelectorAll("*:not(svg *)")] };
  };
  const first = await page();
  const names = buttons(first.doc, PRESSED)
    .map(named)
    .filter((name) => name.toLowerCase().includes(words));
  first.frame.remove();
  /** @type {string[]} */
  const lines = [];
  /** @type {string[]} */
  const seen = [];
  let measured = 0;
  for (const [n, name] of names.entries()) {
    info.textContent = `${n + 1} of ${names.length}: ${name}`;
    // On one page what moves is found, on the next it is watched.
    const a = await page();
    const before = stand(a.all);
    const el = a.find(name);
    if (el) tap(el);
    await sleep(WATCH_MS);
    const most = farthest(before, stand(a.all));
    a.frame.remove();
    if (!el || !most) continue;
    const { frame, all, find } = await page();
    const [button, moves] = [find(name), all[most.n]];
    if (button && moves) {
      measured += 1;
      const win = /** @type {Window} */ (frame.contentWindow);
      const press = (nth = 1) => tap(heir(button, win.document), nth);
      const what = `${moves.localName}.${moves.classList[0] ?? ""} ${["left", "top", "width", "height"][most.i]}`;
      const say = (/** @type {string} */ when, /** @type {Frame[]} */ frames, /** @type {string[][]} */ wrong) => {
        lines.push(...wrong.map(([rule, why]) => `${rule}: ${name}, ${when}: ${why}`));
        seen.push(`${name}, ${when}: ${what} ${told(frames)}`);
      };
      const way = () => {
        const holds = heir(button, win.document).closest("[aria-expanded], [aria-pressed]");
        return holds?.getAttribute("aria-expanded") ?? holds?.getAttribute("aria-pressed") ?? null;
      };
      const on = await watch(win, moves, most.i, () => press());
      say("on", on, judge(on));
      if (way() !== null && isMotion(on)) {
        const off = await watch(win, moves, most.i, () => press());
        say("off", off, judge(off));
        const was = way();
        const fast = await watch(win, moves, most.i, () => {
          for (let i = 0; i < 5; i++) setTimeout(() => press(i + 1), i * FAST_MS);
        });
        // It turns on the way, so only its frames are judged.
        say(
          "five times fast",
          fast,
          judge(fast).filter(([rule]) => rule === "gap" || rule === "heavy"),
        );
        if (way() === was) lines.push(`lost: ${name}: five quick presses end as four would`);
      }
    }
    frame.remove();
  }
  out.textContent = [...lines, "", "Watched:", ...seen].join("\n");
  const note = still ? " The Mac asks for less motion: the page's styles may stand still." : "";
  info.textContent = `Done: ${state.id} at ${w}x${h}, ${measured} buttons that move something, ${lines.length} red.${note}`;
  Object.assign(window, { smoothResult: { state: state.id, measured, lines, seen } });
}

await run();
