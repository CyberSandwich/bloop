// `fit.html?drag=<state>&from=<WxH>&to=<WxH>&step=<px>`: one gallery state in one frame that is dragged through every window
// shape, as a person drags a window, where fit.js loads each of its few sizes afresh. A page has a main part: a room
// screen's code, or the one item a large view shows. Red: `lost` (a control or the main part the large window has is gone,
// cut or covered), `small` (the item could be larger where it stands, in room nothing uses), `wavers` (one size, another
// layout on the way back: it depends on where one came from), `uneven` (heads at different distances from their cards),
// `corner` (a round corner near the code's own), `shrinks` (a larger window with a smaller code), `flips` (a layout that
// comes back after a single step, by a code), `spare` (free height, though the code could take it), `center`. First each button is
// pressed on a page of its own: `dead` (controls.js); `&nopress` leaves that out. The map has a color for each arrangement;
// a press on a cell opens the page at that size. Result: `window.dragResult`.
import { named as buttonName, buttons, dead, framed, plantedPresses } from "./controls.js";
import { PATHS, STATES } from "./fixtures.js";
import { parseSize } from "./sizes.js";

const query = new URLSearchParams(location.search);
const size = (/** @type {string} */ name, /** @type {string} */ other) =>
  /** @type {{w: number, h: number}} */ (parseSize(query.get(name) ?? "") ?? parseSize(other));
const from = size("from", "320x230");
const to = size("to", "2000x1310");
const step = Math.max(4, Number(query.get("step")) || 60);
const sheet = new CSSStyleSheet();
sheet.replaceSync(`
  body { margin: 0; padding: 8px; font-size: 13px; }
  #grid div { display: flex; }
  #grid a { width: 24px; height: 18px; color: darkred; line-height: 18px; text-align: center; text-decoration: none; }
  #json { white-space: pre-wrap; }
  #stage { position: fixed; inset: 0; overflow: hidden; z-index: -1; pointer-events: none; }
  #stage iframe { border: 0; }
`);
document.adoptedStyleSheets = [sheet];
const [info, map, list] = /** @type {[HTMLElement, HTMLElement, HTMLElement]} */ (
  ["info", "grid", "json"].map((id) => document.getElementById(id))
);

/** A corner may come no nearer to the code than this share of the quiet zone beside it. */
const NEAR = 0.7;
/** Free height is spare from this share on, unless the code already takes this share of the width or of the height. */
const FREE = 0.32;
/** What is left of the code where heads come in: core/ways-fit.js, its worst worth. */
const COST = 0.85;
const WIDE = 0.6;
const HIGH = 0.5;
/** With this much free on both sides the group stands in the middle, to within OFF. */
const BAR = 76;
const OFF = 16;
const CODE = ".qr-card";
const ITEM = ".fm-slide";
const MAIN = `${CODE}, ${ITEM}`;
/** What the item may not lie under or grow into, besides the controls. */
const PARTS = ".fm-large-name, .fm-controls, .fm-rail > .list, .notes";
/** An item that could be this many times as wide where it stands is too small; the room it keeps to all else, px. */
const MORE = 1.15;
const AIR = 16;
const QUIET = 4 / 41;

/** @typedef {{left: number, top: number, right: number, bottom: number, width: number, height: number}} Box */
/** @typedef {{w: number, h: number, shape: string, code: number, wrong: string[][]}} Cell */

/** From the code's own corner to the card's round one, for a quiet zone `q` and a radius `r`. */
const clearance = (/** @type {number} */ q, /** @type {number} */ r) => (r <= q ? q : r - (r - q) * Math.SQRT2);

/** The steps of a line at which one shape stands alone between two of another. */
const flips = (/** @type {string[]} */ line) =>
  line.flatMap((shape, i) => (i && line[i - 1] === line[i + 1] && shape !== line[i - 1] ? [i] : []));

/** Whether two boxes come nearer than `air`. @param {Box} a @param {Box} b */
const meets = (a, b, air = 0) =>
  Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 - air &&
  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1 - air;

/**
 * How many times as large a box could be, in its own proportions, held at a corner, the middle of a side or its own middle.
 * It keeps AIR to the window and to the others, or what it has now; what already lies on it holds it back from nothing.
 * @param {Box} at @param {Box[]} others @param {number} w @param {number} h the window
 */
function grows(at, others, w, h) {
  const apart = (/** @type {Box} */ o) =>
    Math.max(o.left - at.right, at.left - o.right, o.top - at.bottom, at.top - o.bottom);
  const held = others.filter((o) => apart(o) >= 0).map((o) => ({ o, air: Math.min(AIR, apart(o)) }));
  const [l, t, r, b] = [at.left, at.top, w - at.right, h - at.bottom].map((room) => Math.min(AIR, room));
  const free = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ by) => {
    const [left, top] = [at.left - (by - 1) * at.width * x, at.top - (by - 1) * at.height * y];
    const [width, height] = [at.width * by, at.height * by];
    const box = { left, top, width, height, right: left + width, bottom: top + height };
    return (
      left >= Number(l) - 1 &&
      top >= Number(t) - 1 &&
      box.right <= w - Number(r) + 1 &&
      box.bottom <= h - Number(b) + 1 &&
      !held.some(({ o, air }) => meets(box, o, air - 1))
    );
  };
  let most = 1;
  for (const x of [0, 0.5, 1]) for (const y of [0, 0.5, 1]) while (free(x, y, most + 0.05)) most += 0.05;
  return most;
}

const box = (/** @type {number[]} */ [left = 0, top = 0, width = 0, height = 0]) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

const planted = () =>
  grows(box([100, 100, 160, 90]), [], 600, 400) > MORE &&
  grows(box([8, 100, 160, 90]), [box([176, 8, 416, 384])], 600, 400) < MORE &&
  grows(box([8, 100, 160, 90]), [box([300, 8, 292, 384])], 600, 400) > MORE &&
  clearance(16, 36) < 16 * NEAR &&
  clearance(16, 24.6) > 16 * NEAR &&
  flips([..."aabaab"]).join() === "2"
    ? ""
    : "a planted case";

const visible = (/** @type {Element} */ el) => el.checkVisibility({ visibilityProperty: true });
const named = (/** @type {Element} */ el) =>
  el.id || el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 24) || el.tagName;

/** What the page must keep at every size: the controls the largest window shows (a skip link waits outside it), and the code. */
const kept = (/** @type {Document} */ doc) =>
  [...doc.querySelectorAll(`a[href], button, input, ${MAIN}`)].filter(
    // What stands in a list that scrolls may be out of sight, and what lies on the item turns its pages.
    (el) =>
      visible(el) && el.getBoundingClientRect().bottom > 0 && !el.closest(".list") && !el.parentElement?.closest(ITEM),
  );

/** What stands beside the item now. */
const around = (/** @type {Document} */ doc, /** @type {Element} */ item) =>
  [...doc.querySelectorAll(`a[href], button, ${PARTS}`)]
    .filter((el) => visible(el) && !el.contains(item) && !item.contains(el) && !el.closest(".list > *"))
    .map((el) => ({ el, at: el.getBoundingClientRect() }))
    .filter(({ at }) => at.width && at.height);

/** How two boxes stand to each other: beside, under or over. */
function stands(/** @type {Box} */ a, /** @type {Box} */ b) {
  if (b.left >= a.right - 1) return ">";
  if (b.right <= a.left + 1) return "<";
  return b.top >= a.bottom - 1 ? "v" : "^";
}

/** One look at the page as it stands. @returns {Cell} */
function look(/** @type {Window} */ win, /** @type {Element[]} */ must) {
  const { innerWidth: w, innerHeight: h, document: doc } = win;
  const wrong = [];
  const boxes = must.map((el) => el.getBoundingClientRect());
  // Where nothing fits the page scrolls, and what lies under the fold is not cut.
  const scrolls = doc.querySelector("main")?.dataset.fit?.includes("scroll");
  for (const [i, el] of must.entries()) {
    const b = /** @type {Box} */ (boxes[i]);
    if (!visible(el) || !b.width) wrong.push(["lost", `${named(el)} is gone`]);
    else if (b.left < -1 || b.top < -1 || b.right > w + 1 || (b.bottom > h + 1 && !scrolls))
      wrong.push(["lost", `${named(el)} is cut`]);
    for (const [j, other] of must.entries()) {
      const o = /** @type {Box} */ (boxes[j]);
      if (j <= i || el.contains(other) || other.contains(el) || !b.width || !o.width) continue;
      if (meets(b, o)) wrong.push(["lost", `${named(el)} and ${named(other)} cover each other`]);
    }
  }
  const heads = [...doc.querySelectorAll(".pane .head")].filter((el) => visible(el) && el.nextElementSibling);
  const gaps = heads.map((el) => {
    const [a, b] = [el, /** @type {Element} */ (el.nextElementSibling)].map((x) => x.getBoundingClientRect());
    return Math.round(Math.max(b.left - a.right, b.top - a.bottom));
  });
  if (gaps.length > 1 && Math.max(...gaps) - Math.min(...gaps) > 1)
    wrong.push(["uneven", `heads ${gaps.join(" and ")} from their cards`]);

  const card = must.find((el) => el.matches(CODE));
  const at = card?.getBoundingClientRect();
  const code = at?.width ?? 0;
  if (card && code) {
    const near = clearance(code * QUIET, parseFloat(win.getComputedStyle(card).borderTopLeftRadius));
    if (near < code * QUIET * NEAR)
      wrong.push(["corner", `${near.toFixed(1)} from the code, beside it ${(code * QUIET).toFixed(1)}`]);
    const group = [...doc.querySelectorAll(".pane > .way > *")].filter(visible).map((el) => el.getBoundingClientRect());
    const over = Math.min(...group.map((b) => b.top));
    const under = h - Math.max(...group.map((b) => b.bottom));
    if (over > BAR && under > BAR && Math.abs(over - under) > OFF)
      wrong.push(["center", `${Math.round(over)} free over it, ${Math.round(under)} under`]);
    const free = 1 - (Math.max(...group.map((b) => b.bottom)) - Math.min(...group.map((b) => b.top))) / h;
    if (free > FREE && code < w * WIDE && code < h * HIGH)
      wrong.push([
        "spare",
        `${Math.round(free * 100)}% of the height is free, the code takes ${Math.round((code / w) * 100)}% of the width`,
      ]);
  }
  const item = must.find((el) => el.matches(ITEM));
  const of = item?.getBoundingClientRect();
  if (item && of?.width && visible(item)) {
    const others = around(doc, item);
    for (const { el, at: o } of others)
      if (el.matches(PARTS) && meets(of, o)) wrong.push(["lost", `${named(el)} lies on the item`]);
    const by = grows(
      of,
      others.map((o) => o.at),
      w,
      h,
    );
    if (by > MORE) wrong.push(["small", `the item could be ${by.toFixed(2)} times as wide`]);
  }
  const shape = [
    heads.length ? "heads" : "bare",
    ...boxes.slice(1).map((b, i) => (b.width ? stands(/** @type {Box} */ (boxes[i]), b) : "-")),
  ];
  return { w, h, shape: shape.join(""), code, wrong };
}

const next = () => new Promise((done) => requestAnimationFrame(done));

/** The page at one more size, once it stands still. */
async function drag(
  /** @type {HTMLIFrameElement} */ frame,
  /** @type {Element[]} */ must,
  /** @type {number} */ w,
  /** @type {number} */ h,
) {
  frame.style.width = `${w}px`;
  frame.style.height = `${h}px`;
  let last = "";
  for (let i = 0; i < 12; i++) {
    await next();
    const now = must.map((el) => Object.values(el.getBoundingClientRect().toJSON()).join()).join(";");
    if (i > 1 && now === last) break;
    last = now;
  }
  // A bar drawn anew on the way has the same button again, another element.
  const gone = must.flatMap((el, i) => (el.isConnected ? [] : [i]));
  if (gone.length) {
    const all = kept(/** @type {Document} */ (frame.contentDocument));
    for (const i of gone) {
      const old = /** @type {Element} */ (must[i]);
      must[i] = all.find((el) => named(el) === named(old)) ?? old;
    }
  }
  return look(/** @type {Window} */ (frame.contentWindow), must);
}

async function run() {
  const state = STATES.find((s) => s.id === query.get("drag"));
  const fault = planted();
  if (!state || fault) {
    info.textContent = fault || `No state ${query.get("drag")}`;
    return;
  }
  const src = `${PATHS[state.surface]}?state=${state.id}${state.search ? `&${state.search}` : ""}&motion=reduce`;
  const stage = /** @type {HTMLElement} */ (document.getElementById("stage"));
  const pressed = query.has("nopress") ? [] : await presses(state, stage);
  const frame = await framed(state, to, stage, { more: "&motion=reduce" });
  const doc = /** @type {Document} */ (frame.contentDocument);
  await doc.fonts.ready;
  const must = kept(doc);

  const span = (/** @type {number} */ a, /** @type {number} */ b) =>
    Array.from({ length: Math.floor((b - a) / step) + 1 }, (_, i) => a + i * step);
  const [widths, heights] = [span(from.w, to.w), span(from.h, to.h)];
  /** @type {Cell[][]} */
  const rows = [];
  for (const h of heights) {
    /** @type {Cell[]} */
    const row = [];
    // There and back, as a hand does: a size has one layout, whichever way one came to it.
    for (const w of widths) row.push(await drag(frame, must, w, h));
    for (const [x, w] of [...widths.entries()].reverse()) {
      const [there, back] = [/** @type {Cell} */ (row[x]), await drag(frame, must, w, h)];
      if (there.shape !== back.shape) there.wrong.push(["wavers", "another layout on the way back"]);
    }
    rows.push(row);
    info.textContent = `${rows.length} of ${heights.length} heights`;
  }
  frame.remove();

  const cell = (/** @type {number} */ y, /** @type {number} */ x) =>
    /** @type {Cell} */ (/** @type {Cell[]} */ (rows[y])[x]);
  for (const y of heights.keys())
    for (const x of widths.keys()) {
      const me = cell(y, x);
      for (const smaller of [x ? cell(y, x - 1) : null, y ? cell(y - 1, x) : null])
        if (smaller && me.code && smaller.code * COST > me.code)
          me.wrong.push([
            "shrinks",
            `${Math.round(me.code)}, but ${Math.round(smaller.code)} at ${smaller.w}x${smaller.h}`,
          ]);
    }
  // Where an item is as large as fits, the bar goes where that is so, and may well come back.
  const [ys, xs] = doc.querySelector(ITEM) ? [[], []] : [[...heights.keys()], [...widths.keys()]];
  for (const y of ys)
    for (const x of flips(widths.map((_, i) => cell(y, i).shape))) cell(y, x).wrong.push(["flips", "along the width"]);
  for (const x of xs)
    for (const y of flips(heights.map((_, i) => cell(i, x).shape)))
      cell(y, x).wrong.push(["flips", "along the height"]);

  draw(rows, state.id, src, pressed);
}

/** Every button that does nothing, each pressed on a page loaded afresh. */
async function presses(/** @type {typeof STATES[number]} */ state, /** @type {HTMLElement} */ stage) {
  const wrong = [];
  const at = { w: Math.min(to.w, 1440), h: Math.min(to.h, 900) };
  /** @type {string[] | null} */
  let names = null;
  for (let i = 0; !names || i < names.length; i++) {
    const frame = await framed(state, at, stage, { more: "&motion=reduce" });
    const win = /** @type {Window} */ (frame.contentWindow);
    if (!names) {
      const fault = await plantedPresses(win);
      if (fault) {
        frame.remove();
        // As a wall that asks the server again and again: its own changes would pass for a press's.
        return [`not judged: the buttons, as the page changes by itself (${fault})`];
      }
      names = buttons(win.document)
        .filter((el) => !el.closest(".list") && !el.parentElement?.closest(ITEM))
        .map(buttonName);
    }
    const name = names[i];
    if (name !== undefined && (await dead(win, name))) wrong.push(`dead: ${name} does nothing`);
    info.textContent = `${i + 1} of ${names.length} buttons pressed`;
    frame.remove();
  }
  return wrong;
}

/** The map, and each fault once a shape with where it is worst seen. */
function draw(
  /** @type {Cell[][]} */ rows,
  /** @type {string} */ state,
  /** @type {string} */ src,
  /** @type {string[]} */ pressed,
) {
  const cells = rows.flat();
  const shapes = [...new Set(cells.map((c) => c.shape))];
  for (const row of rows) {
    const line = document.createElement("div");
    for (const c of row) {
      const a = Object.assign(document.createElement("a"), {
        href: `/dev/frame?src=${encodeURIComponent(src)}&s=${c.w}x${c.h}`,
        title: [`${c.w}x${c.h}, code ${Math.round(c.code)}`, ...c.wrong.map((x) => x.join(": "))].join("\n"),
        textContent: c.wrong.length ? "×" : "",
      });
      a.style.background = `oklch(.86 .09 ${(shapes.indexOf(c.shape) * 137) % 360})`;
      line.append(a);
    }
    map.append(line);
  }
  /** @type {Map<string, Cell[]>} */
  const found = new Map();
  for (const c of cells) for (const [rule] of c.wrong) found.set(`${rule}`, [...(found.get(`${rule}`) ?? []), c]);
  const lines = [...pressed];
  for (const [rule, at] of found) {
    const sizes = [...new Set(at)];
    const first = sizes.slice(0, 6).map((c) => `${c.w}x${c.h} (${c.wrong.find(([r]) => r === rule)?.[1]})`);
    lines.push(`${rule}: ${sizes.length} sizes: ${first.join("; ")}`);
  }
  list.textContent = lines.join("\n");
  const red = cells.filter((c) => c.wrong.length).length;
  info.textContent = `Done: ${state}, ${cells.length} sizes, ${shapes.length} layouts, ${red} red, ${pressed.length} buttons wrong`;
  Object.assign(window, { dragResult: { state, sizes: cells.length, layouts: shapes.length, red, lines, cells } });
}

await run();
