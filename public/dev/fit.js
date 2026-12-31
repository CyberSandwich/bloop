// `fit.html?states=<prefix,...>&sizes=<WxH,...>&proto=<name>`: every gallery state at every size, each in an iframe of exactly that
// size, measured from here (same origin). The result is the table, `<pre id=json>` and `window.fitResult`.
// `&pages=<path,...>` sweeps pages that have no gallery state; with `pages` and no `states`, no gallery state runs.
// A prefix that matches no state runs nothing and says so. It passes only on `0 red, 0 unsettled`: a cell that never
// settled was not judged and fails. While its tab is hidden the sweep waits, unless `&unseen` runs it without paint (unseen.js).
// `&look=<name>` runs a named list of states at its own sizes (looks.js) instead, with `&states=` only those of them; `&sheet`
// leaves every size standing side by side, scaled, under what was found: one state is one picture for a person to judge.
// `&twin` lays each beside its approved twin and says what differs (twin.js); it passes only when each difference has its reason.
// Where a walk's server listens, each state judged at all the sizes of its list is kept for `ui walk --ready`, with the files it
// was drawn from: it holds until one of them changes.
// `&kin` holds every part against those of the approved screens, swept along (kin.js); with no `look` and no `states` it takes
// every list, at a laptop's size and a phone's.
// `&controls` lists each state's visible controls by name with what each does, for a person to read for pointless or
// doubled ones. `&give=<selector>` marks what a toast may cover on a page that does not say so itself (rules.js `toast`).
import { PATHS, STATES } from "./fixtures.js";
import { line as kinLine, parts, plantedKin, unlike, unmarked } from "./kin.js";
import { APART, APPROVED, KNOWN, LOOKS, SHAPES, sizesOf, TWINS } from "./looks.js";
import { controls, measure, narrower, planted, tally } from "./rules.js";
import { heads, measureCards, mute, plantedCards, roomLeft, stuck } from "./rules-card.js";
import { measureLists, plantedLists } from "./rules-list.js";
import { parseSize, SIZES, WHY } from "./sizes.js";
import { differ, plantedTwin, traits } from "./twin.js";
import { clock, wake } from "./unseen.js";

/** A file saved later was not judged, or only in part. */
const BEGAN = Date.now();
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
const kin = query.has("kin");
const some = listed("states", []);
const every = kin && !some.length && !pages.length ? [...new Set(Object.values(LOOKS).flat())] : null;
const named = look === null ? every : (LOOKS[look] ?? [look]);
const approved = kin ? APPROVED : [];
const ids = named && some.length ? named.filter((id) => some.some((name) => id.startsWith(name))) : named;
/** What each state is laid beside: `&twin` takes looks.js TWINS, `&twin=<state>` one for all. */
const twins = query.get("twin") ? { "": query.get("twin") ?? "" } : query.has("twin") ? (TWINS[look ?? ""] ?? {}) : {};
const twinOf = (/** @type {string} */ id) => twins[id] ?? twins[""] ?? "";
const mine = ids ?? listed("states", pages.length ? [] : ["s-", "auth-"]);
const beside = new Set((ids ? ids.map(twinOf) : Object.values(twins)).filter(Boolean));
const asked = [...mine, ...beside, ...approved];
const fits = (/** @type {string} */ id, /** @type {string} */ name) =>
  ids || beside.has(name) || approved.includes(name) ? id === name : id.startsWith(name);
/** What is judged: the rest runs only to be compared with. */
const judged = new Set([...mine.flatMap((name) => STATES.filter((s) => fits(s.id, name))), ...pages].map((s) => s.id));
const unknown = [
  ...asked.filter((name) => !STATES.some((s) => fits(s.id, name))),
  ...some.filter((name) => named && !named.some((id) => id.startsWith(name))),
  ...(query.has("twin") && !Object.keys(twins).length ? [`a twin of ${look}`] : []),
];
const broken = [planted(), ...plantedCards(), ...plantedLists(), ...plantedTwin(), ...plantedKin()]
  .filter(Boolean)
  .join("; ");
const states =
  unknown.length || broken
    ? []
    : [...new Set(asked.flatMap((name) => STATES.filter((s) => fits(s.id, name)))), ...pages];
const sheeted = query.has("sheet");
const proto = query.get("proto");
const listing = query.has("controls");
const give = query.get("give");
const sizes = listed("sizes", kin ? ["1440x900", "390x745"] : (SHAPES[look ?? ""] ?? SIZES)).filter((s) =>
  parseSize(s),
);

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

// This page and those it frames (metrics.js) go on in a tab nobody sees.
if (query.has("unseen")) {
  const beat = clock();
  Object.assign(window, { sweepClock: beat });
  wake(window, beat);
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

/** The page's address where its file has another name. */
const FILES = /** @type {Record<string, string>} */ ({ "/settings": "/account" });
/** The project's own files a page was drawn from. @param {Window} win */
function drawnFrom(win) {
  const { origin, pathname } = win.location;
  const loaded = win.performance.getEntriesByType("resource").flatMap(({ name }) => {
    const url = new URL(name);
    return url.origin === origin ? [url.pathname.replace(/^\/v\/[^/]+(?=\/)/, "")] : [];
  });
  const mine = loaded.filter((path) => /^\/(css|js|img)\//.test(path));
  return [...new Set([...mine, `${FILES[pathname] ?? pathname}.html`])].map((path) => `public${path}`);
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
    if (give)
      for (const el of win.document.querySelectorAll(give)) /** @type {HTMLElement} */ (el).dataset.toast = "give";
    const { fails, warns, qr } = measure(win, state.surface, w);
    // A game or a question has the window to itself (css/play.css): no rule of the cards holds there, and no card stands.
    const play = win.document.querySelector("main > .play");
    const ofCards = play ? { fails: {}, stand: undefined } : measureCards(win);
    Object.assign(fails, ofCards.fails);
    if (play) {
      const card = [...(play.parentElement?.children ?? [])].find((el) => el !== play && el.checkVisibility());
      const wide = Math.round(play.getBoundingClientRect().width);
      if (card || wide !== w) fails.game = [card ? `#${card.id} stands beside it` : `it has ${wide} px of ${w}`];
    }
    if (!play) {
      // Nobody presses a card on a room's wall.
      const lost = ["s", "mstage"].includes(state.surface) ? "" : stuck(win.document.body);
      if (lost) fails.stuck = [lost];
      for (const [rule, what] of [...heads(win.document.body), ...measureLists(win)])
        fails[rule] = [...(fails[rule] ?? []), what];
    }
    // What gave way for the QR (screen-qr.js), for whoever reads the sheet.
    const gave = win.document.querySelector("main")?.dataset.give?.split(" ").at(-1);
    // A wrong path still draws the not-found page, which would pass.
    const status = /** @type {any} */ (win.performance.getEntriesByType("navigation")[0])?.responseStatus;
    if (status >= 400) fails.status = [`HTTP ${status}`];
    answers.delete(win);
    const list = listing ? controls(win) : [];
    const made = beside.size ? traits(win) : null;
    const room = state.surface === "s" || state.surface === "mstage";
    const held = kin ? { parts: parts(win.document.body), unmarked: room ? "" : unmarked(win.document) } : {};
    const files = drawnFrom(win);
    // biome-ignore lint/performance/useDomNodeTextContent: only what is drawn counts
    const down = /isn.t responding/i.test(win.document.body.innerText);
    // Last, since it writes into the page.
    const unheard = await mute(win);
    if (unheard) fails.mute = [unheard];
    const stand = ofCards.stand;
    const drawn = { traits: made, controls: list, files, down, ...held };
    return { state: state.id, size, settled, fails, warns, qr, give: gave, stand, ...drawn };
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
  // Likeness is of one size, so all run at the same ones.
  const at = "path" in state || query.has("sizes") || kin ? sizes : sizesOf(look, state.surface, sizes);
  for (const size of sizes) {
    const cell = row.insertCell();
    if (at.includes(size)) jobs.push({ state, size, cell });
  }
}
// On a sheet a page and its twin stand next to each other, size by size.
if (beside.size) jobs.sort((a, b) => sizes.indexOf(a.size) - sizes.indexOf(b.size));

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
// A busy machine can starve a frame of its time: one that never settled among the others is asked again alone. So is one whose
// page gave up on a late answer: it says that Bloop is down, which the state says at every size or at none.
for (const [at, { state, size }] of jobs.entries()) {
  const own = results.filter((r) => r.state === state.id);
  const gaveUp = results[at].down && own.some((r) => !r.down);
  if (sheeted) results[at].give ??= gaveUp ? "up: not its state?" : undefined;
  else if (!results[at].settled || gaveUp) results[at] = await run(state, size);
}
for (const state of states) {
  const own = results.filter((r) => r.state === state.id);
  narrower(own);
  roomLeft(own);
}
/** Once all rules have spoken, a finding that is fair (looks.js KNOWN) is a warning. */
for (const { state, size, fails, warns } of results)
  for (const [cells, rule, begins, why] of KNOWN) {
    const here = cells.includes(state) || cells.includes(`${state} ${size}`);
    const fair = here ? (fails[rule]?.filter((/** @type {string} */ what) => what.startsWith(begins)) ?? []) : [];
    if (!fair.length) continue;
    warns[rule] = [...(warns[rule] ?? []), ...fair.map((/** @type {string} */ what) => `${what}, known: ${why}`)];
    fails[rule] = fails[rule].filter((/** @type {string} */ what) => !fair.includes(what));
    if (!fails[rule].length) delete fails[rule];
  }
for (const at of jobs.keys()) show(at);
const perState = states.map(
  (s) => /** @type {const} */ ([s.id, tally(results.filter((r) => r.state === s.id).map((r) => r.controls ?? []))]),
);
if (listing)
  document.body.append(
    Object.assign(document.createElement("pre"), {
      id: "controls",
      textContent: perState.map(([id, all]) => [id, ...all.map((line) => `  ${line}`)].join("\n")).join("\n"),
    }),
  );
const laid = results.filter((r) => !beside.has(r.state));
const apart = differ(
  laid,
  twinOf,
  results.filter((r) => beside.has(r.state)),
).map((line) => {
  const why = APART.find(([name, begins]) => name === look && line.what.startsWith(begins))?.[2];
  return { ...line, ...(why ? { why } : {}) };
});
const open = apart.filter((line) => !line.why);
if (beside.size)
  document.body.insertBefore(
    Object.assign(document.createElement("pre"), {
      id: "twin",
      textContent:
        apart
          .map(
            (l) =>
              `${l.why ? "ok " : "-- "}${l.what} (${l.sizes.join(" ")}; ${l.states.length} of ${new Set(laid.map((r) => r.state)).size} states)${l.why ? `: ${l.why}` : ""}`,
          )
          .join("\n") || "nothing differs from its twin",
    }),
    stage,
  );
const likeness = kin
  ? unlike(
      results.filter((r) => judged.has(r.state)),
      results.filter((r) => approved.includes(r.state)),
    )
  : null;
if (likeness) {
  for (const r of results) delete r.parts;
  document.body.insertBefore(
    Object.assign(document.createElement("pre"), {
      id: "kin",
      textContent: [
        ...(likeness.unlike.length ? likeness.unlike.map(kinLine) : ["no part is unlike the approved"]),
        "",
        "New, needs an eye:",
        ...likeness.fresh.map(kinLine),
      ].join("\n"),
    }),
    stage,
  );
}
const result = broken
  ? { broken }
  : unknown.length
    ? { unknown }
    : {
        now: NOW,
        states: states.map((s) => s.id),
        sizes,
        results,
        ...(beside.size ? { apart } : {}),
        ...(likeness ? { kin: likeness } : {}),
        ...(listing ? { controls: Object.fromEntries(perState) } : {}),
      };
/** @type {HTMLElement} */ (document.getElementById("json")).textContent = JSON.stringify(result);
Object.assign(window, { fitResult: result });
const red = results.filter((r) => Object.keys(r.fails).length).length;
const unsettled = results.filter((r) => !r.settled).length;
info.textContent = broken
  ? `Nothing swept, a planted case failed: ${broken}`
  : unknown.length
    ? `No state starts with: ${unknown.join(", ")}`
    : `${sheeted ? `${states.map((s) => s.id)}. ` : ""}Done: ${states.length} states, ${red} red, ${unsettled} unsettled of ${jobs.length} cells${beside.size ? `, ${open.length} differences from the twin without a reason` : ""}${likeness ? `, ${likeness.unlike.length} parts unlike the approved, ${likeness.fresh.length} new` : ""}`;
// A state seen at other sizes than its list's says nothing.
if ((look || pages.length) && !broken && !unknown.length && !query.has("sizes") && !kin && !proto) {
  const kept = states
    .filter((s) => judged.has(s.id) && !beside.has(s.id))
    .map(({ id }) => {
      const own = results.filter((r) => r.state === id);
      return [
        id,
        {
          files: [...new Set(own.flatMap((r) => r.files ?? []))].sort(),
          red: own.filter((r) => Object.keys(r.fails).length).length,
          unsettled: own.filter((r) => !r.settled).length,
          open: open.filter((line) => line.states.includes(id)).length,
        },
      ];
    });
  // Only a walk's server keeps it.
  fetch("/dev/walk/fit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ began: BEGAN, states: Object.fromEntries(kept) }),
  })
    .then((res) => (res.ok ? res.json() : null))
    .then((said) => {
      if (said?.missed.length) info.textContent += ` Not kept: ${said.missed.join("; ")}`;
      else if (said) info.textContent += " Kept.";
    })
    .catch(() => {});
}
