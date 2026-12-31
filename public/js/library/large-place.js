// Where the large view's bar stands (large-view.js), by the room the item leaves in the frame, and how it gets there: it
// stays while the page changes its size, then travels to its new place. The rules are large-frame.js's; this measures and sets.
import { glide, timing } from "../core/motion.js";
import { WAIT } from "../core/wait.js";
import { isText } from "../shared/formats.js";
import { barPlace, columnBetween, fitsBeside, isStrip, leavesSides, stacked } from "./large-frame.js";

/** What a toast takes at the window's foot, px. */
const TOAST = 80;
/** What a press moves is in its place by then, what it loads too, ms. */
const MOVES = 1200;
/** What the name takes with the gap after it, px: as its picture and an arrow, and with enough of its words to be read. */
const NAMED = { arrow: 118, words: 200 };
/** Between two of the bar's buttons, at the most, px. */
const GAP = 8;
/** Between the name and the bar under it, at the least, px. */
const LEAST = 4;

/**
 * @param {object} o
 * @param {HTMLElement} o.frame
 * @param {HTMLElement} o.stage
 * @param {HTMLElement} o.slideBox the item's box, in the stage
 * @param {ReturnType<typeof import("./large-bar.js").createBar>} o.bar
 * @param {Pick<import("./large-view.js").Source, "item" | "phone">} o.source
 * @param {() => boolean} o.placed whether there is a place to choose: the view is open, and more than the item alone is on show
 * @param {() => boolean} o.shares whether something stands beside the item
 * @param {() => Animation | null} o.growing the item on its way to another size
 */
export function createPlace({ frame, stage, slideBox, bar, source, placed, shares, growing }) {
  /**
   * Where the bar stands (library-large.css data-bar), by the room the item leaves in the frame: at the side, from its foot
   * up, of one that is tall or, alone, leaves its sides free at the frame's full height, which it then has (data-full); else
   * right under it; else, and where the thumbnails are under it, in the row on top.
   */
  function placeBar() {
    const bars = /** @type {HTMLElement[]} */ ([...bar.mid.children]);
    const at = frame.dataset.rail;
    if (!placed()) return;
    if (kept) return hold();
    // Beside pages side by side it has its own place, in the frame's corner.
    if (at === "across") {
      frame.removeAttribute("data-full");
      const over = frame.hasAttribute("data-over");
      frame.style.setProperty("--bar-w", over ? `${bar.mid.offsetWidth}px` : "0px");
      frame.removeAttribute("data-tight");
      if (over) {
        frame.dataset.name = "words";
        // In a low window the name would hide much of the page on show: that starts right of it.
        const low = frame.offsetHeight <= Number.parseFloat(getComputedStyle(frame).getPropertyValue("--short"));
        frame.style.setProperty("--name-w", low ? `${bar.name.offsetLeft + bar.name.offsetWidth}px` : "0px");
      } else {
        frame.style.setProperty("--name-w", "0px");
        frame.toggleAttribute(
          "data-tight",
          bar.end.offsetLeft - bar.name.offsetLeft - NAMED.words < bar.mid.offsetWidth,
        );
        fitName(bar.mid);
      }
      for (const other of ["data-between", "data-strip", "data-beside", "data-pair"]) frame.removeAttribute(other);
      return frame.removeAttribute("data-bar");
    }
    const css = getComputedStyle(frame);
    const inset = Number.parseFloat(css.getPropertyValue("--inset"));
    const all = frame.getBoundingClientRect();
    let box = boxed();
    if (!box.height) return;
    // The shape of what is shown, for a page that shares its room by it (presenting.css).
    frame.style.setProperty("--item-ar", (box.width / box.height).toFixed(3));
    const ext = source.item()?.ext ?? "";
    const strip =
      !at &&
      !source.phone() &&
      !isText(ext) &&
      isStrip(
        { w: innerWidth, h: frame.offsetHeight },
        inset,
        box.width / box.height,
        Number.parseFloat(css.getPropertyValue("--short")),
        shares(),
      );
    if (strip !== frame.hasAttribute("data-strip")) {
      frame.toggleAttribute("data-strip", strip);
      frame.removeAttribute("data-full");
      box = boxed();
    }
    // A dialog opens a little smaller than it is: measured as laid out.
    const real = frame.offsetWidth / all.width;
    let right = (all.right - box.right) * real;
    let foot = (all.bottom - box.bottom) * real;
    const text = isText(ext);
    const alone = !at && !source.phone();
    const sides = Number.parseFloat(css.getPropertyValue("--sides"));
    // A text is as wide as its lines, whatever its height.
    let full =
      strip || (alone && shares())
        ? false
        : alone && text
          ? (frame.offsetWidth - box.width * real) / 2 >= sides
          : alone
            ? leavesSides({ w: frame.offsetWidth, h: frame.offsetHeight }, inset, box.width / box.height, sides)
            : at === "left" && frame.hasAttribute("data-full");
    frame.toggleAttribute("data-full", full);
    const [first] = bars;
    if (!first) {
      // A phone's: Download says its word where the row holds it.
      frame.removeAttribute("data-tight");
      frame.toggleAttribute("data-tight", bar.foot.scrollWidth > bar.foot.clientWidth);
      frame.removeAttribute("data-between");
      fitName(bar.end);
      return frame.removeAttribute("data-bar");
    }
    // Measured with its words: a sign alone says nothing of the room they need.
    frame.removeAttribute("data-tight");
    const buttons = /** @type {HTMLElement[]} */ (bars.flatMap((b) => [...b.children]));
    const signs = bars.length > 1 ? first.childElementCount : 0;
    // The item's own signs share a line of it, each wide enough to press.
    const wide = Math.max(...buttons.map((b) => b.offsetWidth), signs * (44 + GAP) - GAP);
    const pad = 2 * Number.parseFloat(getComputedStyle(first).paddingLeft);
    const held = {
      wide: wide + pad,
      sign: (buttons[0]?.offsetHeight ?? 0) + pad + GAP,
      signs,
      count: !!bar.mid.querySelector(".dots"),
    };
    // A text has the row instead where the bar beside it would be higher than the window.
    if (text && full && !stacked(frame.offsetHeight - 2 * inset, held)) {
      full = false;
      frame.removeAttribute("data-full");
      box = boxed();
      right = (all.right - box.right) * real;
      foot = (all.bottom - box.bottom) * real;
    }
    const ratio = box.width / box.height;
    // A small window: the item has all of its height, between the name with the bar under it and Close.
    const tall = frame.offsetHeight - 2 * inset;
    const under =
      alone && !full && !strip && !text && !shares() ? stacked(tall - bar.name.offsetHeight - LEAST, held) : null;
    const words = /** @type {HTMLElement} */ (bar.top.querySelector("h2"));
    frame.dataset.name = "words";
    const rowed = buttons.reduce((sum, b) => sum + b.offsetWidth + GAP, pad * bars.length);
    // Whether the row has no room for the bar beside the name's first words.
    const crowded = bar.end.offsetLeft - bar.name.offsetLeft - NAMED.words < rowed;
    const low = Math.min((frame.offsetHeight - bar.top.offsetHeight - inset) * ratio, frame.offsetWidth - 2 * inset);
    const column =
      under &&
      columnBetween(frame.offsetWidth, tall * ratio, {
        // Whole px round down: one less, and its ending is dots.
        name: bar.name.offsetWidth + words.scrollWidth - words.clientWidth + 1,
        words: NAMED.words,
        arrow: NAMED.arrow,
        bar: under.wide,
        close: bar.end.offsetWidth,
        inset,
        row: crowded ? 0 : low,
      });
    const was = frame.hasAttribute("data-between");
    frame.toggleAttribute("data-between", !!column);
    if (column) {
      frame.style.setProperty("--column", `${column}px`);
      if (column < NAMED.words) frame.dataset.name = "arrow";
      frame.style.setProperty("--close-w", `${bar.end.offsetWidth}px`);
      frame.toggleAttribute("data-pair", !!under?.pair);
      frame.removeAttribute("data-beside");
      frame.classList.remove("has-long-name");
      document.documentElement.style.setProperty("--bar-lift", "0px");
      if (frame.dataset.bar !== "left") frame.dataset.bar = "left";
      return follow();
    }
    if (was) {
      box = boxed();
      right = (all.right - box.right) * real;
      foot = (all.bottom - box.bottom) * real;
    }
    const size = { w: box.width, h: box.height };
    // The item at its largest under the row: what it has now may be less, by the room the bar takes.
    const high = Math.min(stage.offsetHeight - inset, (stage.offsetWidth - 2 * inset) / ratio);
    const most = { w: high * ratio, h: high };
    // Alone it stands in the middle, unless the bar beside it moves it: asked of where it would stand, not of what this chose last.
    if (alone) right = (stage.offsetWidth - most.w) / 2;
    // Set only when it changes, as it fades in at its new place.
    // Never under a text, whose foot moves with its letters: beside it, else in the row on top.
    let to = strip
      ? null
      : text
        ? full
          ? "side"
          : null
        : barPlace(
            // Alone it moves up a little for the bar: all the height it leaves in its own part counts, none of the notes'.
            {
              rail: at,
              full,
              box: size,
              right,
              foot: alone ? stage.offsetHeight - most.h : foot,
            },
            { wide: wide + pad, inset, row: bar.top.offsetHeight },
          );
    // It may reach a little over the item's top, never up to the row.
    const side = stacked(size.h + inset / 2, held);
    if (to === "side" && !full && !text && (!side || (side.pair && right < side.wide + 2 * inset)))
      to = foot >= bar.top.offsetHeight ? "under" : null;
    const next = stacked(most.h, held);
    const beside =
      !to &&
      alone &&
      !strip &&
      !text &&
      !!next &&
      fitsBeside({ w: stage.offsetWidth, h: stage.offsetHeight }, most, {
        wide: next.wide,
        inset,
        crowded,
      });
    if (beside) to = "side";
    frame.toggleAttribute("data-beside", beside);
    frame.toggleAttribute("data-pair", to === "side" && !!(beside ? next : side)?.pair);
    frame.style.setProperty("--bar-side", `${next?.wide ?? wide + pad}px`);
    if (!to) frame.removeAttribute("data-bar");
    else if (frame.dataset.bar !== to) frame.dataset.bar = to;
    box = boxed();
    right = (all.right - box.right) * real;
    foot = (all.bottom - box.bottom) * real;
    // A toast stands over a bar under the item, where that is at the window's foot (library-large.css).
    const row = bar.mid.offsetHeight;
    const lift = to === "under" && foot - inset - row < TOAST ? foot - inset + 8 : 0;
    document.documentElement.style.setProperty("--bar-lift", `${lift}px`);
    frame.style.setProperty("--box-right", `${right}px`);
    // A page larger than its room ends under the window's foot.
    frame.style.setProperty("--box-foot", `${Math.max(foot, inset)}px`);
    frame.style.setProperty("--box-mid", `${((box.left + box.right) / 2 - all.left) * real}px`);
    // In the row the bar is over the item's middle. Where the name would be cut off by it, or pushes it aside, it stands in
    // the middle between the name and Close: never at a place between the two.
    const name = /** @type {HTMLElement} */ (bar.top.querySelector("h2"));
    frame.classList.remove("has-long-name");
    // Asked anew with all its words, or it stays as short as it once had to be.
    frame.dataset.name = "words";
    // Download says its word where the bar then still fits, and the name in the row its own.
    const loose = bar.mid.offsetWidth;
    const free =
      to === "under" ? stage.offsetWidth - 2 * inset : bar.end.offsetLeft - bar.name.offsetLeft - NAMED.words;
    frame.toggleAttribute("data-tight", to !== "side" && loose > free);
    // By its place in the layout: on its way there (stay) it is seen elsewhere.
    const { offsetLeft, offsetWidth } = bar.mid;
    const over = (box.left + box.right - 2 * all.left) * real;
    const aside = !to && offsetWidth > 0 && Math.abs(2 * offsetLeft + offsetWidth - over) > 2;
    const cut = name.scrollWidth > name.clientWidth;
    frame.classList.toggle("has-long-name", !full && !frame.classList.contains("has-name-left") && (cut || aside));
    // In a small window the name gives up its words, then its arrow too, by the room up to what stands beside it in the row.
    fitName(to || !offsetWidth ? bar.end : bar.mid);
    follow();
  }

  /** How much of the name the row has room for, up to what stands beside it. @param {HTMLElement} next */
  function fitName(next) {
    const room = next.offsetLeft - bar.name.offsetLeft;
    frame.dataset.name = room < NAMED.arrow ? "picture" : room < NAMED.words ? "arrow" : "words";
  }

  /** The item's box where it will stand, not where it is on its way there. */
  function boxed() {
    const run = growing();
    const time = run?.playState === "running" ? run.currentTime : null;
    if (time !== null) run?.cancel();
    const box = slideBox.getBoundingClientRect();
    if (run && time !== null) {
      run.play();
      run.currentTime = time;
    }
    return box;
  }

  /** Ends it. @type {ReturnType<typeof setTimeout> | undefined} */
  let staying;
  /** Where it is kept, by its right end: a page count may come or go at its left. @type {DOMRect | null} */
  let kept = null;
  /** The page is about to change its size, at a press on the bar or as an edge is dragged: the bar stays where it is, over the page,
   * and travels to its place once that is over. @param {number} [ms] 0: until it is called again */
  function stay(ms = WAIT.press) {
    clearTimeout(staying);
    if (!kept) {
      kept = bar.mid.getBoundingClientRect();
      trip?.run?.cancel();
      trip = null;
      hold();
    }
    if (!ms) return;
    staying = setTimeout(() => {
      travel();
      kept = null;
      bar.mid.style.transform = "";
      placeBar();
    }, ms);
  }
  function hold() {
    if (!kept?.width) return;
    bar.mid.style.transform = "";
    const now = bar.mid.getBoundingClientRect();
    const [x, y] = [kept.right - now.right, kept.top - now.top];
    if (x || y) bar.mid.style.transform = `translate(${x}px, ${y}px)`;
  }
  const onGrip = (/** @type {Event} */ e) => !!(/** @type {Element} */ (e.target).closest(".grip"));
  frame.addEventListener("pointerdown", (e) => {
    if (e.button || !onGrip(e)) return;
    stay(0);
    const over = new AbortController();
    const end = () => {
      over.abort();
      stay(WAIT.drag);
    };
    for (const type of ["pointerup", "pointercancel"]) addEventListener(type, end, { signal: over.signal });
  });
  // Before the edge's own work.
  frame.addEventListener("keydown", (e) => onGrip(e) && stay(WAIT.drag), true);

  /** The bar on its way: where it stood last, until when it is followed, and its movement. @type {{at: DOMRect, until: number, run: Animation | null} | null} */
  let trip = null;
  /** What a press on the bar is about to do may move the bar: it travels there, and does not jump. */
  function travel() {
    trip = { at: bar.mid.getBoundingClientRect(), until: Date.now() + MOVES, run: null };
  }
  /** Once it is placed. */
  function follow() {
    if (!trip || Date.now() > trip.until) {
      trip = null;
      return;
    }
    const { at, run } = trip;
    // Its new place is read without the movement that is still on.
    const time = run?.playState === "running" ? run.currentTime : null;
    if (time !== null) run?.cancel();
    const to = bar.mid.getBoundingClientRect();
    if (run && time !== null && Math.abs(to.left - at.left) < 1 && Math.abs(to.top - at.top) < 1) {
      run.play();
      run.currentTime = time;
      return;
    }
    // Added to the half width it is drawn back by under an item.
    const next = glide(bar.mid, at, to, false, { ...timing(), composite: "add" });
    if (!next) return;
    // It travels, so it does not fade in there too.
    bar.mid.animate({ opacity: [1, 1] }, timing());
    Object.assign(trip, { at: to, run: next });
  }

  return { placeBar, stay, travel };
}
