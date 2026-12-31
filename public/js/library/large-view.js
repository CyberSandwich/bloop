// The large view's frame, whole, for every page that shows one item as large as fits: the Library's dialog (large.js) and a
// session driven from the hand (phone/presenting.js). It draws the bar (large-bar.js), the pages' thumbnails (large-rail.js) and
// the item in its box, turns the pages, and stands each part by the room there is (large-frame.js, library-large.css;
// the bar: large-place.js). It knows no store: what is shown and what a press does are its `source`'s, so the page that has
// it adds only what is its own.
/** @import {Item} from "./tree.js" */

import { V } from "../core/copy-library-pane.js";
import { crossfade, glide, grow, handover } from "../core/motion.js";
import { fit } from "../core/placement.js";
import { swipe } from "../core/swipe.js";
import { el } from "../core/ui.js";
import { createBar } from "./large-bar.js";
import { holdsAcross, keepsItem, leavesSides, placeThumbs } from "./large-frame.js";
import { createPlace } from "./large-place.js";
import { createRail } from "./large-rail.js";
import { copyOf, endFlips, shotAt, showPage } from "./media.js";
import { createPageEdge } from "./page-edge.js";
import { setWidth } from "./sizes.js";
import { isLink } from "./tree.js";

/** Under this width the bar's middle has no room of its own (library-large.css data-narrow). */
export const NARROW = 900;

/**
 * @typedef {{live: () => boolean, can: (d: number) => boolean, step: (d: number) => number}} Motion a deck's own transitions
 *   and builds: whether they are on show, whether one lies that way, and the page (0-based) a step leads to
 * @typedef {object} Source
 * @property {() => Item | undefined} item the one shown
 * @property {(it: Item) => number} pages how many it turns, 0 when it is not paged
 * @property {(it: Item) => number} page the one on show (0-based)
 * @property {(it: Item, to: number) => void} turn asks for a page
 * @property {(it: Item, how: {large: true, slide: number, repaint: () => void}) => Node[]} media what its box holds
 * @property {(it: Item) => import("./large-bar.js").Parts} parts what the bar holds of it besides its picture and name
 * @property {() => boolean} phone whether the rows are a phone's: nothing in the bar's middle
 * @property {(it: Item) => "scroll" | "rail" | "across" | "none"} rail how its pages stand: scrolled as the item itself, small in a card, side by side alone, where they fit so, or not at all
 * @property {() => number} [width] the width its layout is chosen by, where the frame's own follows from the layout
 * @property {() => HTMLElement[]} [beside] what stands beside the frame's own parts and moves with them
 * @property {(it: Item) => boolean} [own] the box holds something that draws itself, so it is left alone
 * @property {() => boolean} [presenting] the item alone is on show, over all else
 * @property {() => Motion | null | undefined} [motion]
 * @property {(d: number) => boolean} [steps] whether a step that way is left, where more than pages are stepped (a build)
 * @property {(d: number) => void} [commit] a drag's turn is decided and still slides
 * @property {(d: number) => void} [step] a turn has landed, where that is not simply the next page
 * @property {(it: Item, cur: number) => void} [shown] after each drawing
 */

/**
 * @param {object} o
 * @param {HTMLElement} o.frame becomes the `.fm-large`: a dialog over the window, or a part of the page as large as the page makes it
 * @param {Source} o.source
 * @param {Parameters<typeof createBar>[0]} [o.bar] what the bar's name does besides
 */
export function createLargeView({ frame, source, bar: named }) {
  const slideBox = el("div", { class: "fm-slide" });
  const stage = el("div", { class: "fm-stage" }, [slideBox]);
  const bar = createBar(named);
  const presenting = () => !!source.presenting?.();
  const open = () => frame.hasAttribute("open");
  const rail = createRail({
    scrolledTo(page) {
      const it = source.item();
      if (it) source.turn(it, page);
    },
    sized() {
      place();
      placeBar();
    },
    shaped(ratio) {
      frame.style.setProperty("--page-ar", String(ratio));
      place();
    },
  });
  frame.classList.add("fm-large");
  /** The thumbnails were dragged shut: the page has the room, until the grip at the window's left brings them back. */
  let shut = false;
  const opener = el("span", {
    class: "fm-rail-opener grip",
    role: "separator",
    tabindex: "0",
    "aria-orientation": "vertical",
    "aria-label": V.showRail,
    title: V.showRail,
  });
  /** @param {boolean} to */
  function fold(to) {
    if (to === shut) return;
    setWidth("rail", null);
    relay(() => {
      shut = to;
    });
  }
  frame.addEventListener("rail-shut", () => fold(true));
  opener.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    e.preventDefault();
    fold(false);
  });
  opener.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== "ArrowRight") return;
    // Not a turn of the page.
    e.preventDefault();
    e.stopPropagation();
    fold(false);
  });
  const edge = createPageEdge(frame, slideBox, () => {
    place();
    placeBar();
  });
  frame.append(bar.top, rail.node, opener, stage, edge.node, bar.footApart, bar.foot);
  // The stage too: a page that keeps its size (a text) still moves with the room around it.
  const moved = new ResizeObserver(() => placeBar());
  for (const box of [slideBox, stage]) moved.observe(box);

  /** Whether a page, or a build of a deck that moves, lies that way. @param {number} d */
  function can(d) {
    const it = source.item();
    if (!it) return false;
    const motion = source.motion?.();
    if (motion?.live()) return motion.can(d);
    const to = source.page(it) + d;
    return to >= 0 && to < source.pages(it);
  }

  /** Whether the thumbnails stand in a column beside the page. */
  const column = () => frame.dataset.rail === "left" && !presenting();
  /** The page a thumbnail asks for, while its turn sets off; else a turn's neighbor is the next one. @type {number | null} */
  let aim = null;
  /** How far a page larger than its room is scrolled down at its end, px. */
  const spare = () => stage.scrollHeight - stage.clientHeight;
  /** The page a turn brings is seen from its end. */
  let foot = false;
  // On the stage alone: its rail scrolls. A drag or a scroll turns the pages the way it goes, across or down.
  const swiped = swipe(stage, {
    box: slideBox,
    down: () => true,
    // A page larger than its room is scrolled first; from its end the next one comes, and back from its top the end of the last.
    holds: (d) => frame.hasAttribute("data-wide") && (d < 0 ? stage.scrollTop > 1 : stage.scrollTop < spare() - 1),
    rest(d, drawn) {
      foot = drawn && d < 0 && frame.hasAttribute("data-wide");
      return stage.scrollTop - (foot ? spare() : 0);
    },
    // A deck's own transitions replace this one; which way a drag goes stays.
    moves: () => !!source.motion?.()?.live(),
    // Nothing swipes where the pages are scrolled: the stage is out of sight then.
    face: () => (stage.clientWidth ? slideBox.querySelector(":scope > canvas:not(.ghost)") : null),
    ghost(d) {
      const it = source.item();
      const n = (aim ?? (it ? source.page(it) : 0) + d) + 1;
      // A page far off is not read yet at its full size: its thumbnail stands for it on the way.
      const shot = it && [shotAt("large", it.id, n), shotAt("rail", it.id, n)].find((s) => s?.ready);
      return shot?.ready ? copyOf(shot.node) : null;
    },
    can,
    ...(source.commit && { commit: source.commit }),
    step(d) {
      if (source.step) return source.step(d);
      const it = source.item();
      const motion = source.motion?.();
      if (it) turnTo(it, motion?.live() ? motion.step(d) : source.page(it) + d);
    },
  });

  /** A step moves as what asked for it points: across, or down where that was up or down and the thumbnails are a column. */
  const turn = {
    ...swiped,
    /** @param {number} d @param {() => void} [run] @param {() => void} [now] @param {boolean} [down] */
    go: (d, run, now, down = false) => swiped.go(d, run, now, down && column()),
  };
  /**
   * A thumbnail's page comes from where the thumbnail stands: from below or above beside a column, else from its side.
   * @param {number} to @param {() => void} [run] @param {() => void} [now] as `turn.go`
   */
  function goTo(to, run, now) {
    const it = source.item();
    const d = it ? Math.sign(to - source.page(it)) : 0;
    if (!it || !d) return;
    aim = to;
    turn.go(d, run ?? (() => turnTo(it, to)), now, true);
    aim = null;
  }
  /** What a press on the page asks (media.js): a side's step, or "up" and "down" at its upper and lower edge. @param {string | null | undefined} arg @param {(d: number, down?: boolean) => void} [step] */
  function flip(arg, step = (d, down) => turn.go(d, undefined, undefined, down)) {
    if (arg === "up" || arg === "down") step(arg === "up" ? -1 : 1, true);
    else step(Number(arg));
  }

  /** @param {Item} it @param {number} to */
  function turnTo(it, to) {
    if (to >= 0 && to < source.pages(it)) source.turn(it, to);
  }

  /** Whether the item has the stage: where its pages are scrolled, that is out of sight until it is presented. */
  const staged = () => presenting() || !/scroll|across/.test(frame.dataset.rail ?? "");
  /** The box waits for the stage: nothing is read or drawn for it until then. */
  let waits = false;

  function place() {
    stand();
    if (waits && staged()) render(true);
  }
  /** Where the item's pages stand (library-large.css data-rail): by the frame's shape and theirs, again as either changes. */
  function stand() {
    const it = source.item();
    if (!open()) return;
    const [w, h] = [source.width?.() ?? frame.offsetWidth, frame.offsetHeight];
    frame.toggleAttribute("data-narrow", frame.offsetWidth < NARROW);
    const asked = it && frame.dataset.pages ? source.rail(it) : "none";
    const how = shut && asked === "rail" ? "none" : asked;
    frame.toggleAttribute("data-shut", how !== asked);
    const none = () => {
      frame.removeAttribute("data-rail");
      delete frame.dataset.over;
      edge.off();
      rail.show(null, 0, "rail");
    };
    if (!it || how === "none") return none();
    const css = getComputedStyle(frame);
    const px = (/** @type {string} */ name) => Number.parseFloat(css.getPropertyValue(name));
    const inset = px("--inset");
    const ratio = Number(frame.style.getPropertyValue("--page-ar")) || 16 / 9;
    const pages = source.pages(it);
    // A bar at the foot keeps its room.
    const foot = bar.foot.hidden ? 0 : h - bar.foot.offsetTop;
    const { at, columns, size, over } =
      how === "scroll"
        ? { at: "scroll", columns: 1, size: 0, over: "none" }
        : placeThumbs(
            { w: w - 2 * inset, h: h - bar.top.offsetHeight - inset - foot, full: h - 2 * inset },
            ratio,
            {
              side: px("--rail-min"),
              strip: px("--strip-min"),
              thumb: px("--thumb-min"),
              gap: px("--list-pad"),
              apart: inset,
              short: px("--short"),
            },
            pages,
          );
    if (how === "across" && !(at === "across" && holdsAcross({ w, h: h - 2 * inset }, ratio))) return none();
    // A page and its card at the left leave their sides free too, in a frame wide enough: as one item alone does (placeBar).
    const full = at === "left" && !shares() && leavesSides({ w: w - 2 * inset, h }, inset, ratio, 2 * px("--sides"));
    const moved = frame.dataset.rail !== at;
    // The thumbnails change sides while an edge is dragged: what stays in sight travels to its new place.
    const arrive = moved && frame.dataset.rail && !relaying ? leaving() : null;
    frame.toggleAttribute("data-full", full);
    frame.dataset.rail = at;
    if (at === "across" && over !== "none") frame.dataset.over = over ?? "row";
    else delete frame.dataset.over;
    frame.style.setProperty("--columns", String(columns));
    frame.style.setProperty("--thumb-w", `${size}px`);
    const as = at === "scroll" || at === "across" ? "scroll" : "rail";
    rail.show(it, Math.min(source.page(it), pages - 1), as, bar.counted());
    // By a card at the left, two things move to where there is room for the bar's height and a gap: the page count, from the
    // bar to over the card, and the name, from over the page to the frame's corner.
    const room = bar.top.offsetHeight - inset;
    frame.classList.toggle("has-count", at === "left" && !full && rail.leaves(room));
    frame.classList.toggle("has-name-left", at === "left" && !full && rail.above() >= room);
    if (moved) rail.reveal();
    rail.cut(at === "grid");
    // What the page leaves free at its right is the page's to take; beside notes it is theirs.
    if (at !== "left" || full || shares()) edge.off();
    else {
      const most = w - stage.offsetLeft - 2 * inset;
      edge.fit(Math.min((h - bar.top.offsetHeight - inset) * ratio, most), most);
    }
    arrive?.();
  }

  /** Reads where the parts in sight stand; what it returns has each travel from there to its new place. */
  function leaving() {
    if (presenting()) return () => {};
    /** @type {HTMLElement[]} */
    const whole = [slideBox, ...(frame.dataset.rail === "left" ? [rail.card] : [])];
    const parts = [...whole, ...(source.beside?.() ?? [])].map(
      (p) => /** @type {const} */ ([p, p.getBoundingClientRect()]),
    );
    const at = frame.dataset.rail;
    return () => {
      for (const [p, was] of parts) {
        if (!was.width || !p.isConnected || (p === rail.card && frame.dataset.rail !== at)) continue;
        const run = whole.includes(p) ? grow(p, was, p.getBoundingClientRect()) : null;
        if (p === slideBox) growing = run;
        if (whole.includes(p)) continue;
        glide(p, was, p.getBoundingClientRect(), true);
      }
    };
  }
  let relaying = false;
  /** The item on its way to another size. @type {Animation | null} */
  let growing = null;
  /** Does what gives the frame more room or less, and moves everything to its place in one go. @param {() => void} run */
  function relay(run) {
    const arrive = leaving();
    travel();
    relaying = true;
    run();
    place();
    placeBar();
    relaying = false;
    arrive();
  }

  /** Whether something stands beside the item, as its notes: what it leaves free is theirs. */
  const shares = () => frame.dataset.notes === "side";

  const { placeBar, stay, travel } = createPlace({
    frame,
    stage,
    slideBox,
    bar,
    source,
    placed: () => open() && !presenting(),
    shares,
    growing: () => growing,
  });

  /** The face of the item before the one being drawn, kept in the box while the incoming page is read. @type {Element | null} */
  let held = null;
  /** How long the old face stays for an incoming page that is slow (ms), so a name never sits over another item's picture. */
  const HOLD = 700;
  /** Whose nodes stand in the box: while the last item's face waits there for the next one's, still the last one. */
  let filled = "";
  /** The status it was drawn by: a deck whose pages are ready since has another face. */
  let status = "";
  const MEDIA = "canvas, img, video, .loader";

  /**
   * Draws the item in the box. Stepping from one item to another keeps the box's ratio until the incoming face reports its
   * own (a deck's pages are all alike, so the box never moves), keeps the old face until the incoming page is drawn, and
   * cross-fades the two; reduced motion cuts.
   * @param {Item} it @param {number} cur
   */
  function swapItem(it, cur) {
    const changed = slideBox.dataset.item !== it.id;
    const prev = slideBox.dataset.item
      ? (held ?? (changed ? slideBox.querySelector(":scope > :is(canvas, img, video):not(.ghost)") : null))
      : null;
    slideBox.dataset.item = it.id;
    status = it.status;
    const nodes = source.media(it, { large: true, slide: cur, repaint: () => render(true) });
    const face = /** @type {Element | undefined} */ (nodes[0]);
    const { keep, wait, fade } = handover(!!prev, !face?.matches?.(".loader"));
    if (!(keep && face?.matches?.(MEDIA)))
      slideBox.style.setProperty("--ar", String(it.glyph === "video" || isLink(it) ? 16 / 9 : 4 / 3));
    if (wait && prev) {
      held = prev;
      setTimeout(() => {
        if (held !== prev) return;
        held = null;
        render(true);
      }, HOLD);
      return;
    }
    held = null;
    // A text's page is no picture: it has the box alone.
    const over = fade && !!prev && !!face?.matches?.(MEDIA);
    slideBox.replaceChildren(...nodes, ...(over ? [prev] : []));
    filled = it.id;
    if (over) crossfade([/** @type {HTMLElement} */ (face)], [/** @type {HTMLElement} */ (prev)]);
  }

  /** What shows: the title, the item in its box, and the bar. A step redraws these only; the frame stays. @param {boolean} [force] */
  function render(force = false) {
    const it = source.item();
    if (!it || !open()) return;
    const n = source.pages(it);
    const cur = Math.min(source.page(it), Math.max(n - 1, 0));
    // Several pages are all in sight: small by the page, or on a phone as the item itself, scrolled. The arrows on the page are
    // for presenting then.
    const pages = n > 1 ? it.id : "";
    if (frame.dataset.pages !== pages) {
      frame.style.removeProperty("--page-ar");
      edge.reset();
    }
    // Another page is read from its top, but for one scrolled back to.
    if (slideBox.dataset.at !== `${it.id} ${cur}`) {
      stage.scrollTop = foot ? spare() : 0;
      foot = false;
    }
    slideBox.dataset.at = `${it.id} ${cur}`;
    frame.dataset.pages = pages;
    bar.show(it, { pages: n, cur, ...source.parts(it) });
    stand();
    placeBar();
    waits = !staged();
    // What stood here as it is, a film playing say, stands on while its own preview is made.
    const same = slideBox.dataset.item === it.id && (status === it.status || status === "ready") && !force;
    if (waits) held = null;
    else if (source.own?.(it)) slideBox.dataset.item = it.id;
    else if (!held && filled === it.id && slideBox.dataset.item === it.id && slideBox.querySelector(".fm-flip"))
      showPage(slideBox, it, cur, true, render);
    else if (!same || force) swapItem(it, cur);
    source.shown?.(it, cur);
    // Builds are steps too: the arrows end where they do.
    endFlips(slideBox, !(source.steps ?? can)(-1), !(source.steps ?? can)(1));
  }

  fit.add(frame, () => {
    if (!open()) return;
    place();
    placeBar();
  });

  return {
    slideBox,
    stage,
    bar,
    rail,
    turn,
    goTo,
    flip,
    can,
    place,
    placeBar,
    stay,
    travel,
    relay,
    render,
    /**
     * What a key does here: the arrows and a presenter's clicker turn pages; Up and Down leave an item of one page for the
     * next (`file`), but never while it is presented. @param {(d: number) => void} file @param {(d: number, down?: boolean) => void} [step]
     * @returns {Record<string, () => void>}
     */
    keys(file, step = (d, down) => turn.go(d, undefined, undefined, down)) {
      const upDown = (/** @type {number} */ d) => {
        const it = source.item();
        if (keepsItem(it ? source.pages(it) : 0, presenting())) step(d, true);
        else file(d);
      };
      return {
        ArrowLeft: () => step(-1),
        ArrowRight: () => step(1),
        PageUp: () => step(-1, true),
        PageDown: () => step(1, true),
        ArrowUp: () => upDown(-1),
        ArrowDown: () => upDown(1),
      };
    },
  };
}
