// The one owner of movement (design.md section 8): a thing that travels from where it was, fades, folds, or takes a tint
// with it. Web Animations only; no frame callback and no timer ever resets a style. Reduced motion (still.js) makes
// every call here a no-op that leaves the end state, so a caller never branches on it. Loaded by what moves: the
// viewer's and the phone's item swaps, and the library's regions, never the library's first paint.

import { ms, still, token } from "./still.js";

/** A motion's clock from the page's tokens: `dur` and `ease` name custom properties, read when the motion starts. @param {string} [dur] @param {string} [ease] */
export function timing(dur = "--dur-glide", ease = "--ease-move") {
  // A curve whose sheet is not in yet would make `animate` throw.
  return { duration: ms(dur), easing: token(ease) || "ease" };
}

/** @typedef {{left: number, top: number, width: number, height: number}} Place */
/** A place is a rect's four numbers; the nearest whole pixel is still. */
const moved = (/** @type {number} */ a, /** @type {number} */ b) => Math.abs(a - b) >= 1;

/**
 * `el` travels from `from` to `to` (rects read before and after it was placed), and with `size` grows or shrinks too:
 * width and height together, as a box with an aspect-ratio takes the one left unset from the one animated.
 * @param {HTMLElement} el @param {Place} from @param {Place} to @param {boolean} [size] @param {KeyframeAnimationOptions} [opts]
 * @returns {Animation | null} null when still, or when nothing moved
 */
export function glide(el, from, to, size = false, opts = timing()) {
  /** @type {Record<string, string[]>} */
  const frames = {};
  if (moved(from.left, to.left) || moved(from.top, to.top))
    frames.translate = [`${from.left - to.left}px ${from.top - to.top}px`, "0 0"];
  if (size && (moved(from.width, to.width) || moved(from.height, to.height))) {
    frames.width = [`${from.width}px`, `${to.width}px`];
    frames.height = [`${from.height}px`, `${to.height}px`];
  }
  return still() || !Object.keys(frames).length ? null : el.animate(frames, opts);
}

/**
 * As `glide` with `size`, for a box that keeps its shape: drawn larger or smaller on the way and never laid out again, so what
 * is in it costs nothing.
 * @param {HTMLElement} el @param {Place} from @param {Place} to @returns {Animation | null} null when still, or when nothing moved
 */
export function grow(el, from, to) {
  const at = [from.left - to.left, from.top - to.top];
  if (still() || !to.width || !from.width || !(moved(from.width, to.width) || at.some((d) => moved(d, 0)))) return null;
  const frames = { translate: [`${at[0]}px ${at[1]}px`, "0 0"], scale: [String(from.width / to.width), "1"] };
  return el.animate({ ...frames, transformOrigin: ["0 0", "0 0"] }, timing());
}

/**
 * `el` fades in, or from where it stands fades out and is removed; `pop` is the scale it grows in from and shrinks out to.
 * @param {HTMLElement} el @param {boolean} out @param {KeyframeAnimationOptions} [opts] @param {number} [pop]
 */
export function fade(el, out, opts = timing(), pop = 1) {
  const now = out ? getComputedStyle(el).opacity : "0";
  if (still()) return void (out && el.remove());
  const frames = { opacity: out ? [now, "0"] : [now, "1"], ...(pop === 1 ? {} : { scale: out ? [1, pop] : [pop, 1] }) };
  const a = el.animate(frames, out ? { ...opts, fill: "forwards" } : opts);
  if (out)
    a.finished.then(
      () => el.remove(),
      () => el.remove(),
    );
}

/**
 * `el`, a copy of a tile, travels by `dx`, `dy` shrinking and fading, and is gone at the end: the other selected rows
 * gathering into the one dragged.
 * @param {HTMLElement} el @param {number} dx @param {number} dy
 */
export function fly(el, dx, dy) {
  if (still()) return el.remove();
  const frames = { translate: ["0 0", `${dx}px ${dy}px`], scale: [1, 0.4], opacity: [1, 0] };
  el.animate(frames, timing("--dur-gather")).finished.then(
    () => el.remove(),
    () => el.remove(),
  );
}

/** A motion goes back from where it is and holds where it ends: its start is an end now. @param {Animation} a */
export function turnBack(a) {
  a.effect?.updateTiming({ fill: "both" });
  a.reverse();
}

/** How much of `row` is seen down to the foot of the box it scrolls in, px: the rest of a long one would take most of the motion's time out of sight. @param {HTMLElement} row */
function seenHeight(row) {
  let foot = innerHeight;
  for (let box = row.parentElement; box; box = box.parentElement)
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) foot = Math.min(foot, box.getBoundingClientRect().bottom);
  return Math.min(row.offsetHeight, Math.max(0, foot - row.getBoundingClientRect().top));
}

/**
 * The rows of a folded section close (`open` false: each row's height runs to 0, which carries the rows below with it) or
 * open again; `chevron` turns with them. `done` resolves when they are over; a closing fold holds its end (the rows are
 * still drawn until the caller changes what is), so the caller calls `cancel` once the state is set, or the held fill
 * outlives the rows and hides them when they return. `turn` sends the rows back from where they are, as often as asked, and
 * gives the new `done`; a turned fold holds its end either way. Every way starts at once: one played backward would
 * start as slowly as it ends.
 * @param {HTMLElement[]} rows @param {boolean} open @param {Element | null} [chevron]
 * @returns {{done: Promise<unknown>, turn: () => Promise<unknown>, cancel: () => void}}
 */
export function fold(rows, open, chevron) {
  if (still()) return { done: Promise.resolve(), turn: () => Promise.resolve(), cancel() {} };
  const clock = timing("--dur-pop", "--ease-fold");
  /** What moves, and how it stands shut and open. @type {{el: Element, shut: Record<string, string>, full: Record<string, string>}[]} */
  const parts = rows.map((row) => {
    const h = `${seenHeight(row)}px`;
    const gap = getComputedStyle(/** @type {Element} */ (row.parentElement)).rowGap;
    return {
      el: row,
      shut: { height: "0px", minHeight: "0px", marginTop: `-${gap}`, opacity: "0" },
      full: { height: h, minHeight: h, marginTop: "0px", opacity: "1" },
    };
  });
  if (chevron) parts.push({ el: chevron, shut: { rotate: "0deg" }, full: { rotate: "90deg" } });
  let runs = /** @type {Animation[]} */ ([]);
  /** @param {FillMode} fill @param {Record<string, string>[]} [from] */
  const go = (fill, from) => {
    runs = parts.map(({ el, shut, full }, i) =>
      el.animate([from?.[i] ?? (open ? shut : full), open ? full : shut], { ...clock, fill }),
    );
    return Promise.all(
      rows.map((row, i) => {
        const run = runs[i];
        row.style.overflow = "hidden";
        // A turn has begun the next one by the time the one before it is let go of.
        const clear = () => run === runs[i] && row.style.removeProperty("overflow");
        return run?.finished.then(clear, clear);
      }),
    );
  };
  return {
    done: go(open ? "none" : "forwards"),
    turn: () => {
      // All are read before any is let go of, so nothing jumps between the two.
      const at = parts.map(({ el, shut }) => {
        const now = /** @type {Record<string, string>} */ (/** @type {unknown} */ (getComputedStyle(el)));
        return Object.fromEntries(Object.keys(shut).map((k) => [k, now[k] ?? ""]));
      });
      for (const a of runs) a.cancel();
      open = !open;
      return go("forwards", at);
    },
    cancel: () => {
      for (const a of runs) a.cancel();
    },
  };
}

/** Whether a running slide ends hidden. Its own playbackRate says so a frame late: a turn is applied with the next frame. @type {WeakMap<Animation, boolean>} */
const hiding = new WeakMap();

/**
 * A side panel leaves its place (`hide`) or comes back: in the row it fades, travels a step outward, and its margin
 * takes its width and the row's gap away, so its neighbor widens in step; floating over the page it only fades. `side`:
 * -1 a panel on the left, 1 on the right. A change of mind midway turns the slide back from where it is. Once it lands
 * the panel is hidden or shown and nothing is held; reduced motion lands at once.
 * @param {HTMLElement} el @param {boolean} hide @param {-1 | 1} side
 */
export function slide(el, hide, side) {
  const run = el.getAnimations().find((a) => a.id === "slide");
  if ((run ? hiding.get(run) : el.hidden) === hide) return;
  if (run) {
    hiding.set(run, hide);
    return run.reverse();
  }
  const now = still();
  el.hidden = hide && now;
  if (now) return;
  const floating = getComputedStyle(el).position === "fixed";
  /** @type {PropertyIndexedKeyframes} */
  const frames = { opacity: [1, 0] };
  if (!floating) {
    const step = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--space-4"));
    const gap = Number.parseFloat(getComputedStyle(/** @type {Element} */ (el.parentElement)).columnGap) || 0;
    frames.translate = ["0 0", `${side * step}px 0`];
    frames[side < 0 ? "marginInlineEnd" : "marginInlineStart"] = ["0px", `${-(el.offsetWidth + gap)}px`];
  }
  const clock = floating ? timing("--dur-float", "--ease-out") : timing("--dur-pop");
  // It runs forward to hidden and backward to shown.
  const a = el.animate(frames, { ...clock, id: "slide", fill: "forwards" });
  hiding.set(a, hide);
  if (!hide) a.reverse();
  a.finished.then(
    () => {
      if (hiding.get(a)) el.hidden = true;
      a.cancel();
    },
    () => {},
  );
}

/**
 * `el`, as wide as its content, glides from `from` to `to` px wide; held at the end (its min-width would snap it back
 * while the rows that set it are still folding), so the caller cancels it once they are gone.
 * @param {HTMLElement} el @param {number} from @param {number} to
 */
export function widen(el, from, to) {
  if (still() || !moved(from, to)) return null;
  const w = [`${from}px`, `${to}px`];
  return el.animate({ width: w, minWidth: w, maxWidth: w }, { ...timing("--dur-pop"), fill: "forwards" });
}

// The tint that follows the pointer: one per box of rows, in an isolated box (z-index -1), so a selected row's own tint
// shows over it. A selected row's tint travels the same way (`tint`).
const ROWS =
  ".fm-menu > .menu-item, .sheet-menu > .menu-item, .fm-side > .list > .fm-nav, #list :is(.fm-row, button.fm-add), #view .card .row";
/** The box whose tint shows, and where the pointer last was. @type {HTMLElement | null} */
let lit = null;
let at = /** @type {[number, number]} */ ([0, 0]);
/** The row the tint was last sent to. @type {Element | null} */
let litRow = null;
/** Each tint's glide in flight, so the next starts from where it is. @type {WeakMap<Element, Animation>} */
const gliding = new WeakMap();

/** The file list is one box: an open folder's rows sit in a nested block, and the tint glides in and out of it. @param {Element} row @returns {HTMLElement} */
const boxOf = (row) =>
  /** @type {HTMLElement} */ (
    row.closest("#list > .list, .is-flat #view") ?? row.closest("#view .card") ?? row.parentElement
  );
const tintOf = (/** @type {Element | null} */ box) =>
  /** @type {HTMLElement | null} */ (box?.querySelector(":scope > .fm-glide") ?? null);

/** A row's ⋯ rides on the tint, so it travels with it; the row's own stays clickable underneath. A copy: pointer events pass through. @param {HTMLElement} g @param {Element} row @param {DOMRect} r */
function carryMore(g, row, r) {
  // None on show while picking: a row gives its ⋯ up then.
  const own = row.matches(".fm-row") ? row.querySelector(".fm-more") : null;
  const more = own?.getClientRects().length ? own : null;
  let copy = /** @type {HTMLElement | null} */ (g.querySelector(":scope > .fm-more"));
  if (more && !copy) {
    copy = /** @type {HTMLElement} */ (g.appendChild(more.cloneNode(true)));
    for (const a of ["data-act", "data-id", "aria-label", "title"]) copy.removeAttribute(a);
    copy.tabIndex = -1;
    copy.setAttribute("aria-hidden", "true");
  }
  if (!copy) return;
  copy.hidden = !more;
  if (more) copy.className = more.className;
  if (more) copy.style.setProperty("right", `${r.right - more.getBoundingClientRect().right}px`);
}

/** The tint onto `row`, gliding from where it is now (mid-glide too); `jump` puts it there unseen. A row spans its box less a fixed margin, so the width is kept as that margin: the tint follows the box as it resizes under a still pointer. @param {HTMLElement} g @param {Element} row @param {HTMLElement} box @param {boolean} jump */
function place(g, row, box, jump) {
  const [r, b, now, bs] = [
    row.getBoundingClientRect(),
    box.getBoundingClientRect(),
    getComputedStyle(g),
    getComputedStyle(box),
  ];
  const [bl, bt, br] = [
    Number.parseFloat(bs.borderLeftWidth),
    Number.parseFloat(bs.borderTopWidth),
    Number.parseFloat(bs.borderRightWidth),
  ];
  const from = { translate: now.translate, width: now.width, height: now.height };
  // Computed border widths, not the integer clientLeft/Top/Width: at page zoom the rects are fractional and those round.
  const to = {
    translate: `${r.left - b.left - bl + box.scrollLeft}px ${r.top - b.top - bt + box.scrollTop}px`,
    width: `calc(100% - ${b.width - bl - br - r.width}px)`,
    height: `${r.height}px`,
  };
  gliding.get(g)?.cancel();
  for (const [k, v] of Object.entries({ ...to, opacity: "1" })) g.style.setProperty(k, v);
  if (!jump && !still())
    gliding.set(
      g,
      g.animate(
        { translate: [from.translate, to.translate], width: [from.width, to.width], height: [from.height, to.height] },
        timing("--dur-move", "--ease-out"),
      ),
    );
  carryMore(g, row, r);
}

function unlight() {
  const g = tintOf(lit);
  lit = null;
  litRow = null;
  if (!g) return;
  if (!still()) g.animate({ opacity: [1, 0] }, timing("--dur-hover", "--ease-out"));
  g.style.setProperty("opacity", "0");
}

/** A pointer over a row: the tint comes to it, fading in where it was hidden, gliding where it was showing. @param {PointerEvent} e */
export function hover(e) {
  if (e.pointerType !== "mouse") return;
  at = [e.clientX, e.clientY];
  const row = e.target instanceof Element ? e.target.closest(ROWS) : null;
  if (!row || /** @type {HTMLButtonElement} */ (row).disabled)
    return void (lit && !lit.contains(/** @type {Node} */ (e.target)) && unlight());
  const box = boxOf(row);
  if (lit && lit !== box) unlight();
  box.classList.add("fm-glide-box");
  let g = tintOf(box);
  if (!g) {
    g = document.createElement("span");
    g.className = "fm-glide";
    box.append(g);
  }
  const fresh = lit !== box || g.style.opacity !== "1";
  // pointerover fires again for each element inside the row: the tint is already headed there, and a restart would
  // begin a new glide from wherever the last one is mid-flight (a jump, sharpest at page zoom's fractional px).
  if (!fresh && row === litRow) return;
  litRow = row;
  place(g, row, box, fresh);
  if (fresh && !still()) g.animate({ opacity: [0, 1] }, timing("--dur-hover", "--ease-out"));
  lit = box;
}

/** After a redraw (a sort, a folder opened, a place changed) the tint keeps to the row under a still pointer; none under it, it goes. */
export function rehover() {
  const g = tintOf(lit);
  if (!g || !lit || g.style.opacity !== "1") return;
  const row = document.elementFromPoint(at[0], at[1])?.closest(ROWS);
  if (row && boxOf(row) === lit) {
    litRow = row;
    place(g, row, lit, false);
  } else unlight();
}

/** Where a selection's tint is now, in `box`: the one in flight when a glide is under way, else `row`'s. Read before the selection moves. @param {Element | null} box @param {Element | null | undefined} row @returns {DOMRect | null} */
export const tintAt = (box, row) =>
  (box?.querySelector(":scope > .fm-cur-glide") ?? row)?.getBoundingClientRect() ?? null;

/**
 * The selection's tint travels from `was` (`tintAt`) to `now`, the row that took it, instead of jumping: a stand-in under
 * the rows of `box` (and a copy of `carry`, a control the tint shows, such as the row's ⋯), the row's own tint held back
 * until it lands. A glide still under way is taken over from where it is.
 * `clock` is the glide's timing (`timing()`); unset, it reads the library's tokens, defined only in its lazy CSS.
 * @param {HTMLElement | null} now @param {Place | null | undefined} was @param {HTMLElement} box @param {string} [carry] @param {KeyframeAnimationOptions} [clock]
 */
export function tint(now, was, box, carry = "", clock = undefined) {
  // Stopped, not only removed: a removed tint's animation still finishes, and its ending would clear is-arriving on a row a newer glide is heading for.
  const old = box.querySelector(":scope > .fm-cur-glide");
  for (const a of old?.getAnimations() ?? []) a.cancel();
  old?.remove();
  for (const el of box.querySelectorAll(".is-arriving")) el.classList.remove("is-arriving");
  if (!now || !was || still()) return;
  const [r, b] = [now.getBoundingClientRect(), box.getBoundingClientRect()];
  if (!moved(r.top, was.top) && !moved(r.left, was.left)) return;
  const stand = document.createElement("span");
  stand.className = "fm-cur-glide";
  const put = {
    top: `${r.top - b.top - box.clientTop + box.scrollTop}px`,
    left: `${r.left - b.left - box.clientLeft + box.scrollLeft}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
    background: getComputedStyle(now).backgroundColor,
  };
  for (const [k, v] of Object.entries(put)) stand.style.setProperty(k, v);
  const ctl = carry ? now.querySelector(carry) : null;
  if (ctl) {
    const k = ctl.getBoundingClientRect();
    const copy = /** @type {HTMLElement} */ (ctl.cloneNode(true));
    copy.removeAttribute("data-act");
    copy.tabIndex = -1;
    copy.setAttribute("aria-hidden", "true");
    for (const [p, v] of Object.entries({
      position: "absolute",
      left: `${k.left - r.left}px`,
      top: `${k.top - r.top}px`,
      margin: "0",
      visibility: "visible",
    }))
      copy.style.setProperty(p, v);
    stand.append(copy);
  }
  box.classList.add("fm-glide-box");
  box.append(stand);
  now.classList.add("is-arriving");
  const run = glide(stand, was, r, true, clock);
  (run?.finished ?? Promise.resolve()).then(
    () => {
      stand.remove();
      now.classList.remove("is-arriving");
    },
    () => {},
  );
}

/**
 * How a box hands one item's face to the next. `held`: an old face is there to hand over from. `drawn`: the incoming face
 * is drawn (false while its loader stands in). The box keeps its old ratio while the incoming face's is unknown, so a
 * step between items of one ratio never moves it; the old face stays until the incoming one is drawn, then they
 * cross-fade. Reduced motion cuts, keeping nothing.
 * @param {boolean} held @param {boolean} drawn @returns {{keep: boolean, wait: boolean, fade: boolean}}
 */
export function handover(held, drawn) {
  const fade = held && !still();
  return { keep: held, wait: fade && !drawn, fade };
}

/**
 * Fades `into` in and `out` (already placed over it, in one box) away over 200 ms, opacity only; the last leaves at
 * the end unless a later change took it back (it is no longer inert). A picture is `display: contents`: its img fades.
 * `way` (px) also slides them along the block axis: the incoming from `way` away, the outgoing to `-way`.
 * @param {HTMLElement[]} into @param {HTMLElement[]} out @param {number} [way]
 */
export function crossfade(into, out, way = 0) {
  const opts = timing("--dur-out", "--ease-out");
  for (const n of [...into, ...out]) {
    const gone = out.includes(n);
    const face = n.localName === "picture" ? (n.querySelector("img, canvas") ?? n) : n;
    n.inert = gone;
    // One grid cell on the stage; the preview places its last one itself.
    n.style.gridArea = "1/1";
    for (const a of face.getAnimations()) a.cancel();
    const frames = {
      opacity: gone ? [1, 0] : [0, 1],
      ...(way ? { translate: gone ? ["0 0", `0 ${-way}px`] : [`0 ${way}px`, "0 0"] } : {}),
    };
    face.animate(frames, opts).finished.then(
      () => gone && n.inert && n.remove(),
      () => {},
    );
  }
}
