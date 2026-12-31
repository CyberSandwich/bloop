// What the mark says, as one piece of glass: the bubble and its tail are one outline, cut from one pane, and the tail glides
// along the edge after the mark. One frame callback, only while the mark or the tail moves; never at rest.

const SVG = "http://www.w3.org/2000/svg";
/** How far the pane reaches past the bubble, so there is room for the tail; bubble.css's too. */
const ROOM = 24;
/** The tail: half its foot along the edge, and its length. */
const FOOT = 15,
  LONG = 16;
/** How long it takes to close most of the way to where the mark is, in seconds. */
const LAG_S = 0.22;
/** And of the way to a new size: done within the breath before a line. */
const GROW_S = 0.11;
/** The bubble's own way after the mark: how long most of it takes, how much of a bob it takes up, how near the window's edge. */
const DRIFT_S = 0.24,
  BOB = 0.55,
  EDGE = 10;
/** How long the mark is afloat, in ms (mascot.css's --afloat). */
const AFLOAT_MS = 9000;
/** As fast as this into the window's edge hurts, in px a second, thrown or pushed; softer it says nothing. And very hard. */
const HARD = 600,
  WILD = 2200;
/** Still for this long, and the frames stop: longer than the mark hangs at the top of its rise. */
const REST_S = 0.8;
/** Points on each round corner. */
const ARC = 10;

/** @typedef {{ x: number, y: number, at: number }} Point on the edge, `at` px round it from the top left */

/** The edge of a rounded box as points, clockwise. @param {number} w @param {number} h @param {number} r */
function edge(w, h, r) {
  /** @type {Point[]} */
  const points = [];
  let at = 0;
  /** @type {[number, number, number][]} */
  const corners = [
    [w - r, r, -0.5],
    [w - r, h - r, 0],
    [r, h - r, 0.5],
    [r, r, 1],
  ];
  for (const [cx, cy, from] of corners)
    for (let i = 0; i <= ARC; i++) {
      const turn = (from + i / ARC / 2) * Math.PI;
      const [x, y] = [cx + r * Math.cos(turn), cy + r * Math.sin(turn)];
      const last = points.at(-1);
      if (last) at += Math.hypot(x - last.x, y - last.y);
      points.push({ x, y, at });
    }
  const [first, last] = [/** @type {Point} */ (points[0]), /** @type {Point} */ (points.at(-1))];
  return { points, round: at + Math.hypot(first.x - last.x, first.y - last.y) };
}

/** @typedef {ReturnType<typeof edge>} Edge */

/** @param {number} at @param {number} round */
const wrap = (at, round) => ((at % round) + round) % round;

/** The point `at` px round the edge. @param {Edge} of @param {number} at */
function point({ points, round }, at) {
  const to = wrap(at, round);
  let i = points.findIndex((p) => p.at > to);
  if (i < 0) i = points.length;
  const [a, b] = [/** @type {Point} */ (points[i - 1]), /** @type {Point} */ (points[i % points.length])];
  const k = (to - a.at) / ((i === points.length ? round : b.at) - a.at || 1);
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}

/** How far round the edge the point nearest to (x, y) is. @param {Edge} of @param {number} x @param {number} y */
function nearest({ points, round }, x, y) {
  let [best, at] = [Number.POSITIVE_INFINITY, 0];
  points.forEach((a, i) => {
    const b = /** @type {Point} */ (points[(i + 1) % points.length]);
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const k = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    const far = Math.hypot(x - a.x - k * dx, y - a.y - k * dy);
    if (far < best) [best, at] = [far, a.at + k * Math.hypot(dx, dy)];
  });
  return { far: best, at: wrap(at, round) };
}

/** The whole outline, its tail `at` px round the edge and `long` px out. @param {Edge} of @param {number} at @param {number} long */
function outline(of, at, long) {
  const n = (/** @type {number} */ v) => (v + ROOM).toFixed(1);
  const put = (/** @type {{ x: number, y: number }} */ p) => `${n(p.x)} ${n(p.y)}`;
  const [a, b, mid] = [point(of, at - FOOT), point(of, at + FOOT), point(of, at)];
  const wide = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  // Clockwise, so out is to the left of the way along the edge.
  const [ox, oy] = [(b.y - a.y) / wide, -(b.x - a.x) / wide];
  const tip = { x: mid.x + ox * long, y: mid.y + oy * long };
  const start = wrap(at + FOOT, of.round);
  const rest = of.points
    .map((p) => ({ p, on: wrap(p.at - start, of.round) }))
    .filter(({ on }) => on > 0 && on < of.round - 2 * FOOT)
    .sort((p, q) => p.on - q.on);
  // Each side leaves the edge along it and turns to a round tip.
  const [ax, ay] = [(b.x - a.x) / wide, (b.y - a.y) / wide];
  const lean = (/** @type {number} */ side, /** @type {number} */ along, /** @type {number} */ up) => ({
    x: tip.x + ax * side * along - ox * up,
    y: tip.y + ay * side * along - oy * up,
  });
  const blunt = Math.min(1, long / LONG) * 3;
  const side = long * 0.6;
  return `M${put(b)}${rest.map(({ p }) => `L${put(p)}`).join("")}L${put(a)}Q${put(lean(-1, 6.5, side))} ${put(lean(-1, blunt, blunt))}Q${put(tip)} ${put(lean(1, blunt, blunt))}Q${put(lean(1, 6.5, side))} ${put(b)}Z`;
}

/**
 * Typing, in ms: before it starts, a letter, and the breath after a sign, where a line wraps and after a line; and the same
 * for what was read before.
 */
const FIRST = { soon: 500, letter: 26, breath: 260, wrap: 180, line: 420 };
const AGAIN = { soon: 200, letter: 9, breath: 90, wrap: 110, line: 170 };
/** What it says on a wall, one a throw, in turn, and on one it was hurled at; how it goes on once home, and how long after. */
const OUCH = [
  "Ouch!!",
  "Hey!! Rude!!",
  "Stop that!!",
  "Not the face!!",
  "Do I look like a ball?!",
  "Ow!! My good side!!",
  "I have feelings, y’know!!",
  "I bruise easily!!",
  "Again?! Really?!",
  "Okay, who raised you?!",
];
const WHAM = [
  "AAAAH!!",
  "OOOF!!",
  "I saw my life flash by!!",
  "Straight to HR with this!!",
  "Was that a wall?!",
  "I’m seeing pixels…",
  "Tell my files I love them!!",
];
const ANYWAYS = "Anyways…";
const HOME_MS = 450;
/** To who has had all of it before them this long, in ms, it says these instead, one each time it is home; the last stays. */
const READ_MS = 3000;
const GO = [
  "Anyways, give it a go!!",
  "Open bloop.here on a laptop and scan it with your phone 👀",
  "But… maybe don’t end up doomscrolling",
];
const MORE = [
  GO,
  GO,
  ["Whatcha still doin’ here?!", "Try it!!"],
  ["Ok then, ig it’s a waiting game"],
  ["…"],
  ["Ok, pls stop", "My creator didn’t give me enough pre-made lines"],
];

/**
 * Types the words out. They are all in the page from the start, so nothing moves and a screen reader has the whole; what is
 * yet to come is only painted clear (a highlight, about.css). A tap on the bubble shows the rest at once, and so does a
 * browser without highlights, or one asked for less motion. Thrown at a wall the mark says so, once a throw however often it
 * bounces, and back home it takes up its words again, or asks who has read them to try it.
 * @param {HTMLElement} says @param {ReturnType<typeof followMark>} mark the glass grows with each line, in the breath before it
 */
export function talk(says, { reach, hear }) {
  if (!globalThis.Highlight || !CSS.highlights || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  /** What scrolls in a small window (about.css); the row being typed is kept in view until the reader scrolls. */
  const view = /** @type {HTMLElement} */ (says.querySelector(".says-words"));
  let byHand = false;
  for (const type of ["wheel", "touchstart", "keydown", "pointerdown"])
    view.addEventListener(
      type,
      () => {
        byHand = true;
      },
      { passive: true },
    );
  /** @param {HTMLElement} line @param {number} row */
  function keep(line, row) {
    if (byHand || !view.contains(line) || view.scrollHeight <= view.clientHeight) return;
    const foot = line.offsetTop - view.offsetTop + (row + 1) * Number.parseFloat(getComputedStyle(line).lineHeight);
    view.scrollTop = Math.max(view.scrollTop, foot - view.clientHeight);
  }
  const lines = /** @type {HTMLElement[]} */ ([...says.querySelectorAll("h1, p")]);
  const ouch = document.createElement("span");
  ouch.className = "says-ouch";
  ouch.setAttribute("aria-hidden", "true");
  ouch.hidden = true;
  const more = document.createElement("div");
  more.className = "says-more";
  more.setAttribute("aria-hidden", "true");
  more.hidden = true;
  /** What of MORE is said now, and how many of them were said to their end. */
  let [asks, asked] = [/** @type {HTMLElement[]} */ ([]), 0];
  says.append(ouch, more);
  let [timer, typing, read] = [0, false, false];
  let [soft, wham] = [0, 0];
  /** When all of it was there to read, and whether it has been for long enough. */
  let [since, known] = [Number.POSITIVE_INFINITY, false];

  /** All of these lines are yet to come. @param {HTMLElement[]} of */
  function all(of) {
    const yet = new Range();
    yet.setStart(/** @type {Text} */ (/** @type {HTMLElement} */ (of[0]).firstChild), 0);
    yet.setEndAfter(/** @type {Text} */ (/** @type {HTMLElement} */ (of[of.length - 1]).firstChild));
    return yet;
  }
  function end() {
    clearTimeout(timer);
    typing = false;
    if (more.hidden) {
      CSS.highlights.delete("yet");
      [read, since] = [true, performance.now()];
      reach(null);
    } else {
      // Only now is it said: a hit before this has it told again, whole.
      asked += 1;
      CSS.highlights.set("yet", new Highlight(all(lines)));
      reach(asks.at(-1) ?? null, Number.POSITIVE_INFINITY);
    }
  }
  /** Types its words, or what it asks. */
  function start() {
    if (known) {
      asks = /** @type {string[]} */ (MORE[Math.min(asked, MORE.length - 1)]).map((words, i) => {
        const line = document.createElement(i ? "p" : "strong");
        line.textContent = words;
        return line;
      });
      more.replaceChildren(...asks);
    }
    const pace = read && !known ? AGAIN : FIRST;
    const now = known ? asks : lines;
    const words = now.map((line) => /** @type {Text} */ (line.firstChild));
    const yet = all(now);
    CSS.highlights.set("yet", known ? new Highlight(all(lines), yet) : new Highlight(yet));
    typing = true;
    ouch.hidden = true;
    more.hidden = !known;
    reach(now[0] ?? null);
    if (!byHand) view.scrollTop = 0;
    // A slow device (about.js): there at once.
    if (document.documentElement.classList.contains("is-slow")) return end();
    let [line, on, row] = [0, 0, 0];
    /** How far down the letter at `i` of its line is. @param {number} i */
    const down = (i) => {
      const one = new Range();
      one.setStart(/** @type {Text} */ (words[line]), i);
      one.setEnd(/** @type {Text} */ (words[line]), i + 1);
      return one.getBoundingClientRect().top;
    };
    const type = () => {
      // Nothing is typed in a hidden tab; it goes on when the tab is back.
      if (document.hidden) {
        document.addEventListener("visibilitychange", () => typing && type(), { once: true });
        return;
      }
      const { data } = /** @type {Text} */ (words[line]);
      const said = /** @type {HTMLElement} */ (now[line]);
      // An emoji is two units, never typed by halves.
      on += (data.codePointAt(on) ?? 0) > 0xffff ? 2 : 1;
      yet.setStart(/** @type {Text} */ (words[line]), on);
      let wait = /[…,.!]/.test(data.charAt(on - 1)) && data[on] === " " ? pace.breath : pace.letter;
      // A letter on a new row, after a space or a hyphen: the glass makes room for the row first.
      if (on < data.length && data[on] !== " ") {
        const next = Math.round((down(on) - down(0)) / Number.parseFloat(getComputedStyle(said).lineHeight));
        if (next > row) {
          row = next;
          reach(said, row);
          keep(said, row);
          wait = pace.wrap;
        }
      }
      if (on >= data.length) {
        [line, on, row, wait] = [line + 1, 0, 0, pace.line];
        if (line >= words.length) return end();
        reach(now[line] ?? null);
        keep(/** @type {HTMLElement} */ (now[line]), 0);
      }
      timer = setTimeout(type, wait);
    };
    timer = setTimeout(type, pace.soon);
  }

  says.addEventListener("click", () => {
    if (typing) end();
  });
  hear({
    hit(wild) {
      clearTimeout(timer);
      CSS.highlights.set("yet", new Highlight(all(lines)));
      known ||= performance.now() - since >= READ_MS;
      since = Number.POSITIVE_INFINITY;
      typing = false;
      more.hidden = true;
      ouch.textContent = (wild ? WHAM[wham++ % WHAM.length] : OUCH[soft++ % OUCH.length]) ?? null;
      ouch.hidden = false;
      reach(ouch);
    },
    home() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!known) {
          // The page's heading keeps its name.
          const hello = /** @type {HTMLElement} */ (lines[0]);
          hello.setAttribute("aria-label", hello.getAttribute("aria-label") ?? hello.textContent ?? "");
          hello.textContent = ANYWAYS;
        }
        start();
      }, HOME_MS);
    },
  });
  start();
}

/**
 * @param {HTMLElement} says the bubble @param {HTMLElement} host where the mark is
 * @returns `reach` makes the glass as large as the words up to that line, and that row of it where it wraps, or whole. Only
 *   the cut grows: the bubble's own box is whole from the start, so nothing round it moves. `hear` takes who is told when the
 *   mark, thrown, first hits the window's edge, and when it is home after that.
 */
export function followMark(says, host) {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  // Less motion asked for, or a device that cannot keep up (about.js).
  const calm = {
    get matches() {
      return motion.matches || document.documentElement.classList.contains("is-slow");
    },
  };
  const view = says.querySelector(".says-words");
  /** More words than room: the glass stays whole and in its place while they scroll. */
  const tall = () => !!view && view.scrollHeight > view.clientHeight + 1;
  const pane = document.createElement("div");
  pane.className = "says-pane glass";
  const line = document.createElementNS(SVG, "svg");
  line.setAttribute("class", "says-line");
  line.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  line.append(path);
  says.prepend(pane, line);
  says.classList.add("is-one");

  /** @type {Edge | null} */
  let of = null;
  let [at, long, frame, last, still] = [-1, 0, 0, 0, 0];
  /** The size it is cut to, 0 for not cut yet, and the line it is to reach. */
  let [w, h] = [0, 0];
  /** @type {HTMLElement | null} */
  let upTo = null;
  let rows = 1;

  /** The lines so far, the one it is at too: it is as wide as the widest row of them, and never narrower from line to line. */
  function said() {
    if (upTo?.matches(".says-ouch")) return [upTo];
    const all = [...(upTo?.parentElement ?? view ?? says).children];
    return upTo ? all.slice(0, all.indexOf(upTo) + 1) : all;
  }
  /** Where its longest row ends. @param {Element} line */
  function right(line) {
    const words = new Range();
    words.selectNodeContents(line);
    return words.getBoundingClientRect().right;
  }

  /** Takes the cut toward its size; the tail keeps its place on the edge. @param {DOMRect} box @param {number} s */
  function grow(box, s) {
    const css = getComputedStyle(says);
    const [side, foot] = [Number.parseFloat(css.paddingRight), Number.parseFloat(css.paddingBottom)];
    const line = upTo?.getBoundingClientRect();
    const wide = tall() ? box.width : Math.max(...said().map(right)) - box.x + side;
    const high =
      line && !tall()
        ? line.y - box.y + Math.min(line.height, rows * Number.parseFloat(css.lineHeight)) + foot
        : box.height;
    const k = calm.matches || !w ? 1 : 1 - Math.exp(-s / GROW_S);
    const near = (/** @type {number} */ now, /** @type {number} */ to) =>
      Math.abs(to - now) < 0.3 ? to : now + (to - now) * k;
    const [wn, hn] = [Math.min(box.width, near(w, wide)), Math.min(box.height, near(h, high))];
    if (of && wn === w && hn === h) return of;
    const foothold = of && at >= 0 ? point(of, at) : null;
    [w, h] = [wn, hn];
    const next = edge(w, h, Math.min(w / 2, h / 2, Number.parseFloat(css.borderTopLeftRadius) || 0));
    if (foothold) at = nearest(next, foothold.x, foothold.y).at;
    cut = true;
    return next;
  }
  let cut = false;

  /** How far the bubble is from its own place, in px, and whether a hand has had the mark: its way in is not followed. */
  let [dx, dy, placed] = [0, 0, false];
  /** How far the mark and what stands on it are moved up, so that a short text and the mark are in the middle too. */
  let lift = 0;
  /** Of that, what it drifted. */
  let [sx, sy] = [0, 0];
  let had = false;
  /** @type {{ hit: (wild: boolean) => void, home: () => void } | null} */
  let told = null;
  /** This throw has not hit yet; it has, and is not home yet. */
  let [fresh, hurt] = [false, false];
  host.addEventListener("pointerdown", () => {
    [had, fresh] = [true, true];
  });
  /** Where the mark was, and how fast it went, in px a second. */
  let [px, py, vx, vy] = [0, 0, 0, 0];
  /** When it was last set afloat, and how far it rises and sinks. */
  let [afloat, bob] = [Number.NEGATIVE_INFINITY, 0];
  host.addEventListener("animationstart", (e) => {
    if (e.animationName !== "m-bob") return;
    // about.css hands the length over in px.
    [afloat, bob] = [performance.now(), Number.parseFloat(getComputedStyle(host).scrollMarginTop) || 0];
    wake();
  });

  /** Whether the mark, thrown or pushed, runs into the window's edge, or is home. @param {number} s */
  function feel(s) {
    const hero = host.querySelector(".m-hero");
    if (!hero || !had || !s) return;
    const at = hero.getBoundingClientRect();
    // As fast as it came or still comes: a wall may stop it within the frame.
    const [nx, ny] = [(at.x - px) / s, (at.y - py) / s];
    const into = Math.max(
      at.left < 1 ? -Math.min(vx, nx) : 0,
      at.right > innerWidth - 1 ? Math.max(vx, nx) : 0,
      at.top < 1 ? -Math.min(vy, ny) : 0,
      at.bottom > innerHeight - 1 ? Math.max(vy, ny) : 0,
    );
    [vx, vy, px, py] = [nx, ny, at.x, at.y];
    if (hero.matches(".is-out") && into > HARD && fresh) {
      [fresh, hurt] = [false, true];
      told?.hit(into > WILD);
    } else if (hurt && !hero.matches(".is-out, .is-held")) {
      hurt = false;
      told?.home();
    }
  }

  /**
   * The bubble drifts after the mark: half as far as that bobs, all the way as it is dragged, inside the window, on its other
   * side where this one has no room. Beside it, it starts level with it and makes room downward as it grows; over it, it stands
   * on it, in its middle, and grows upward. @param {DOMRect} box @param {DOMRect} mark @param {number} s
   */
  function drift(box, mark, s) {
    const home = host.getBoundingClientRect();
    const hero = host.querySelector(".m-hero")?.getBoundingClientRect() ?? home;
    const mid = (/** @type {DOMRect} */ r) => /** @type {[number, number]} */ ([r.x + r.width / 2, r.y + r.height / 2]);
    const [[hx, hy], [cx, cy], [, my]] = [mid(home), mid(hero), mid(mark)];
    const [left, top] = [box.x - dx, box.y - dy];
    /** The lowest it may stand, at the height it is cut to. */
    const low = box.height - h;
    const beside = home.right <= left;
    // Only at home: away, the mark reckons from where its home was when it was taken.
    if (!host.querySelector(".m-hero.is-out")) {
      const more = /** @type {HTMLElement | null} */ (says.querySelector(".says-more:not([hidden])"));
      const spare = more ? box.height - 2 * more.offsetTop - more.offsetHeight : 0;
      const to = beside || calm.matches ? 0 : more || !lift ? -spare / 2 : lift;
      const by = Math.abs(to - lift) < 0.1 ? to - lift : (to - lift) * (1 - Math.exp(-s / DRIFT_S));
      if (by) {
        lift += by;
        host.style.translate = `0 ${lift.toFixed(2)}px`;
        still = 0;
      }
    }
    let [x, y] = [0, 0];
    // Its place for its size goes with the size, at once; only what the mark does is drifted after.
    let [ax, ay] = [0, 0];
    if (home.width && !calm.matches && !tall()) {
      if (beside) ay = Math.max(0, Math.min(low, hy - top - h / 2));
      else [ax, ay] = [(box.width - w) / 2, low + lift];
      [x, y] = [ax, ay + (my - cy) * BOB];
      if (had && Math.hypot(cx - hx, cy - hy) >= 1) {
        x += cx - hx;
        y += cy - hy;
        const gap = beside ? left - home.right : home.top - lift - top - box.height;
        if (beside && left + x + w > innerWidth - EDGE) x = cx - home.width / 2 - gap - w - left;
        if (!beside && top + y < EDGE) y = cy + home.height / 2 + gap - top;
      } else if (beside) {
        // At home it keeps its room to the buttons under it: afloat it rides that much higher, less and less as the bob dies
        // down, so it goes down as freely as up.
        const rest = Math.max(0, 1 - (performance.now() - afloat) / AFLOAT_MS);
        y = Math.min(y - Math.min(1, rest * 1.15) * bob * BOB, low);
      }
      x = Math.max(EDGE - left, Math.min(innerWidth - EDGE - w - left, x));
      y = Math.max(EDGE - top, Math.min(innerHeight - EDGE - h - top, y));
    }
    const k = placed && !calm.matches ? 1 - Math.exp(-s / DRIFT_S) : 1;
    placed = true;
    sx += (x - ax - sx) * k;
    sy += (y - ay - sy) * k;
    let tx = ax + sx;
    const ty = ay + sy;
    // Nor past the window's side.
    if (!calm.matches) tx = Math.max(EDGE - left, Math.min(innerWidth - EDGE - w - left, tx));
    if (Math.hypot(tx - dx, ty - dy) < 0.02) return false;
    [dx, dy] = [tx, ty];
    says.style.transform = `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px)`;
    return true;
  }

  function step(/** @type {number} */ now) {
    frame = 0;
    const box = says.getBoundingClientRect();
    const mark = (host.querySelector(".m-float") ?? host).getBoundingClientRect();
    if (!box.width) return;
    // A frame's own time can be from before it was asked for.
    const s = Math.max(0, Math.min(0.05, (now - last) / 1000));
    last = now;
    feel(s);
    of = grow(box, s);
    const [ox, oy] = [dx, dy];
    if (drift(box, mark, s)) still = 0;
    box.x += dx - ox;
    box.y += dy - oy;
    const [x, y] = [mark.x + mark.width / 2 - box.x, mark.y + mark.height / 2 - box.y];
    const { at: to, far } = nearest(of, x, y);
    const inside = x > 0 && x < w && y > 0 && y < h;
    // Behind the glass, touching it, or not on the page: it draws in.
    const out = mark.width && !inside ? Math.max(0, Math.min(LONG, far - mark.width / 2 - 2)) : 0;
    let way = wrap(to - at, of.round);
    if (way > of.round / 2) way -= of.round;
    const first = at < 0;
    const k = first || calm.matches ? 1 : 1 - Math.exp(-s / LAG_S);
    const [was, before] = [at, long];
    at = first ? to : wrap(at + way * k, of.round);
    long += (out - long) * k;
    if (first || cut || Math.abs(at - was) > 0.02 || Math.abs(long - before) > 0.02) {
      cut = false;
      const d = outline(of, at, long);
      pane.style.clipPath = `path("${d}")`;
      path.setAttribute("d", d);
      still = 0;
    } else still += s;
    if (still < REST_S) frame = requestAnimationFrame(step);
  }
  const wake = () => {
    still = 0;
    if (frame) return;
    last = performance.now();
    frame = requestAnimationFrame(step);
  };

  new ResizeObserver(() => {
    // Whole already: it goes with the window at once.
    if (!upTo) {
      of = null;
      [at, w, h] = [-1, 0, 0];
    }
    wake();
  }).observe(says);
  addEventListener("resize", wake);
  // The mark says that it moves by its own class and place; its eyes, which follow the pointer, are not that.
  new MutationObserver((all) => {
    if (all.some(({ target, type }) => type === "childList" || /** @type {Element} */ (target).matches(".m-hero")))
      wake();
  }).observe(host, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style"] });
  step(performance.now());
  let begun = false;
  /** @param {HTMLElement | null} line @param {number} [row] */
  const reach = (line, row = 0) => {
    // The first line: from a small drop.
    if (!begun) {
      begun = true;
      of = null;
      [at, w, h] = [-1, 44, 44];
      placed = false;
    }
    upTo = line;
    rows = row + 1;
    wake();
  };
  return {
    reach,
    /** @param {{ hit: (wild: boolean) => void, home: () => void }} who */
    hear(who) {
      told = who;
    },
  };
}
