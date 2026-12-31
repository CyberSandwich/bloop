// The large view's pages, all of a paged item's in one card. On a wide window it is the rail: small, numbered, the one on show
// ringed; a tap shows that page and the arrows step while the focus is in it. It stands beside the page or under it (large.js
// place, library-large.css); at the side its edge resizes it (pointer.js), until the page loads again. On a phone it is the item
// itself: the pages full width, scrolled down, the page on show the one scrolled to; one at a time is for presenting. Only
// the pages in sight and near it are in the page and drawn; in place of the rest stands room as large as they are, by their
// shape (library-large.css .fm-rail-room), so that nothing moves as they come and go.
/** @import {Item} from "./tree.js" */
import { V } from "../core/copy-library-pane.js";
import { el } from "../core/ui.js";
import { cutCard, pageAt } from "./large-frame.js";
import { dropDecks, keepPages, pageIn } from "./media.js";

/** Pages this far past the ones in sight are there ahead (px). */
const NEAR = 300;
/** Pages that come while the list is scrolled are read this much later (ms), so that a fling reads only where it goes slowly. */
const READ_MS = 80;
/** A mouse held down drags the pages once it has gone this far (px). */
const GRAB = 6;

/**
 * @param {object} o
 * @param {(page: number) => void} o.scrolledTo told the page (0-based) a scroll brings on show
 * @param {(ratio: number) => void} o.shaped told the pages' width by their height, once one is drawn
 * @param {() => void} o.sized told when the card's size changes
 */
export function createRail({ scrolledTo, shaped, sized }) {
  // It takes the focus of a page scrolled out of the list.
  const list = el("div", { class: "list", tabindex: "-1" });
  const edge = el("span", { class: "fm-rail-edge grip", role: "separator", "aria-label": V.resizeRail });
  // The page count, over the card where there is room for it (large.js place), else the bar's.
  const count = el("span", { class: "dots" });
  const over = el("div", { class: "fm-controls glass" }, [count]);
  // The card's shape where its last line is not full (cut).
  const shape = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  shape.setAttribute("class", "fm-rail-cut");
  shape.setAttribute("aria-hidden", "true");
  const line = shape.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "path"));
  const node = el("nav", { class: "fm-rail", hidden: "" }, [over, shape, list, edge]);
  /** The room of the pages before and after the ones in the list. */
  const before = el("span", { class: "fm-rail-room", hidden: "" });
  const after = el("span", { class: "fm-rail-room", hidden: "" });
  new ResizeObserver(() => {
    sized();
    // Where the pages are scrolled, another size of them moves them all: the page on show is brought back.
    if (place === "scroll") reveal();
    else fill();
  }).observe(list);
  /** @type {Item | null} */
  let item = null;
  let at = -1;
  /** @type {"rail" | "scroll"} */
  let place = "rail";
  /** The list was moved to a page here, not by hand: where it lands says nothing about the page on show. */
  let placed = true;
  /** The pages in the list, by page (0-based). @type {Map<number, HTMLElement>} */
  const rows = new Map();
  /** Their width by their height, as it was last told. */
  let ratio = 0;

  const draw = () => {
    if (!item) return;
    for (const [i, row] of rows) {
      const box = row.lastElementChild;
      const page = pageIn(item, i + 1, place, draw);
      if (!box || !page || box.firstElementChild === page) continue;
      box.replaceChildren(page);
      box.classList.remove("skel");
      const now = page.width / page.height;
      if (now === ratio) continue;
      ratio = now;
      shaped(ratio);
      // They all have another size now.
      if (place === "scroll") reveal();
      else fill();
    }
  };
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let reading;
  /** @param {number} ms */
  function read(ms) {
    if (!ms) {
      clearTimeout(reading);
      reading = undefined;
      return draw();
    }
    reading ??= setTimeout(() => read(0), ms);
  }

  /** @param {Item} it @param {number} i */
  function rowOf(it, i) {
    const deck = it.glyph === "deck";
    return el(
      "button",
      {
        class: "fm-rail-item",
        type: "button",
        "data-act": "large-page",
        "data-arg": String(i),
        "aria-label": (deck ? V.slideN : V.pageN)(i + 1),
        ...(i === at && { "aria-current": "true" }),
      },
      [el("span", { class: "count-pill glass" }, [String(i + 1)]), el("span", { class: "fm-rail-page skel" })],
    );
  }

  /** How the pages lie (library-large.css data-rail): whether from left to right, and how many to a line. */
  function lay() {
    const frame = node.parentElement;
    const sideways = /row|across/.test(frame?.dataset.rail ?? "");
    return { sideways, each: sideways ? 1 : Number(frame?.style.getPropertyValue("--columns")) || 1 };
  }

  /** Where the lines are (px): the first one's start, from one to the next, and between two. */
  function lines() {
    const { sideways, each } = lay();
    const shown = /** @type {HTMLElement[]} */ ([...list.children].filter((c) => !c.hasAttribute("hidden")));
    const [first, last] = [shown[0], shown.at(-1)];
    const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
    if (!item || !first || !last) return { start: 0, pitch: 0, gap };
    const [start, end] = sideways
      ? [first.offsetLeft, last.offsetLeft + last.offsetWidth]
      : [first.offsetTop, last.offsetTop + last.offsetHeight];
    return { start, pitch: (end - start + gap) / Math.ceil(item.pages / each), gap };
  }

  /** Has the pages from `from` up to `to` in the list, and room for the rest. @param {number} from @param {number} to @param {number} each */
  function put(from, to, each) {
    if (!item) return;
    for (const [i, row] of rows) {
      if (i >= from && i < to) continue;
      if (row.contains(document.activeElement)) list.focus({ preventScroll: true });
      row.remove();
      rows.delete(i);
    }
    /** @type {Element} */
    let last = before;
    for (let i = from; i < to; i++) {
      const row = rows.get(i) ?? rowOf(item, i);
      rows.set(i, row);
      if (last.nextElementSibling !== row) last.after(row);
      last = row;
    }
    for (const [room, pages] of /** @type {const} */ ([
      [before, from],
      [after, item.pages - to],
    ])) {
      const n = Math.ceil(pages / each);
      room.hidden = !n;
      room.style.setProperty("--n", String(n));
    }
  }

  /**
   * Has the pages in the list that are in sight or near it, or would be with page `on` in sight.
   * @param {number} [on] @param {number} [ms] how much later the ones that come are read
   */
  function fill(on, ms = 0) {
    if (!item) return;
    const { pages } = item;
    const { sideways, each } = lay();
    /** The first page of a line. */
    const line = (/** @type {number} */ n) => Math.min(Math.max(n, 0) * each, pages);
    if (!rows.size) {
      const from = line(Math.floor(Math.max(on ?? at, 0) / each));
      put(from, Math.min(from + each, pages), each);
    }
    const { start, pitch } = lines();
    const seen = sideways ? list.clientWidth : list.clientHeight;
    // Not laid out, as in a dialog still shut: it is filled as it gets its size.
    if (!(pitch > 0 && seen)) return;
    const scrolled = sideways ? list.scrollLeft : list.scrollTop;
    // A page to come may stand at either end of the sight.
    const least = on === undefined ? scrolled - start : Math.floor(on / each) * pitch;
    const from = line(Math.floor((least - NEAR - (on === undefined ? 0 : seen)) / pitch));
    const to = line(Math.ceil((least + seen + NEAR) / pitch));
    if (rows.size === to - from && rows.has(from) && rows.has(to - 1)) return;
    put(from, to, each);
    keepPages(place, item.id, from + 1, to);
    read(ms);
  }

  function clear() {
    clearTimeout(reading);
    reading = undefined;
    dropDecks(place, new Set());
    rows.clear();
    list.replaceChildren();
    [item, at, ratio] = [null, -1, 0];
  }

  /** Whether the pages run from left to right, past the card's width. */
  const across = () => list.scrollWidth > list.clientWidth;
  // A mouse's wheel only turns up and down.
  list.addEventListener(
    "wheel",
    (e) => {
      if (!across() || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || e.ctrlKey) return;
      e.preventDefault();
      list.scrollLeft += e.deltaY;
    },
    { passive: false },
  );
  // Nor can it drag a list, as a finger does.
  /** @type {{x: number, left: number, moved: boolean} | null} */
  let grab = null;
  list.addEventListener("pointerdown", (e) => {
    grab =
      e.pointerType === "mouse" && e.button === 0 && place === "scroll" && across()
        ? { x: e.clientX, left: list.scrollLeft, moved: false }
        : null;
  });
  list.addEventListener("pointermove", (e) => {
    if (!grab || !(e.buttons & 1)) return;
    if (!grab.moved && Math.abs(e.clientX - grab.x) < GRAB) return;
    if (!grab.moved) list.setPointerCapture(e.pointerId);
    grab.moved = true;
    list.scrollLeft = grab.left + grab.x - e.clientX;
  });
  // The click that ends a drag chooses no page.
  list.addEventListener(
    "click",
    (e) => {
      if (grab?.moved) e.stopPropagation();
      grab = null;
    },
    true,
  );
  for (const by of ["pointerdown", "wheel", "keydown"])
    list.addEventListener(by, () => (placed = false), { passive: true });
  list.addEventListener("scroll", () => {
    fill(undefined, READ_MS);
    if (!item || place !== "scroll" || placed) return;
    const [from, all, seen] = lay().sideways
      ? [list.scrollLeft, list.scrollWidth, list.clientWidth]
      : [list.scrollTop, list.scrollHeight, list.clientHeight];
    const i = pageAt(from, all, seen, { ...lines(), pages: item.pages });
    if (i === at) return;
    mark(i);
    scrolledTo(i);
  });

  /** @param {number} cur */
  function mark(cur) {
    rows.get(at)?.removeAttribute("aria-current");
    at = cur;
    rows.get(cur)?.setAttribute("aria-current", "true");
  }

  /** Brings the page on show into sight, in a rail its neighbors too: what comes next is seen before it is shown. */
  function reveal() {
    placed = true;
    // One that is not in the list is out of sight: it is put there first.
    if (!rows.has(at)) fill(Math.max(at, 0));
    const page = rows.get(at);
    if (!page) return;
    // As far as three fit: past that the page itself would be cut.
    const [high, wide] = [page.offsetHeight, page.offsetWidth];
    const down = 3 * high <= list.clientHeight ? high : 0;
    const across = 3 * wide <= list.clientWidth ? wide : 0;
    page.style.scrollMargin = place === "scroll" ? "" : `${down}px ${across}px`;
    page.scrollIntoView(place === "scroll" ? { block: "start", inline: "start" } : { block: "nearest" });
    fill();
  }

  return {
    node,
    card: list,
    clear,
    reveal,
    /** Whether the whole card leaves `room` (px) free over it. @param {number} room */
    leaves: (room) => list.scrollHeight + room <= node.clientHeight,
    /** The card ends where its pages do: no empty places in the last of several lines, unless it scrolls. @param {boolean} lines */
    cut(lines) {
      const last = rows.get((item?.pages ?? 0) - 1);
      const [box, end] = [list.getBoundingClientRect(), last?.getBoundingClientRect()];
      const css = getComputedStyle(list);
      const pad = Number.parseFloat(css.paddingLeft);
      const x = end ? end.right - box.left + pad : box.width;
      const y = end ? end.top - box.top : 0;
      const on = lines && y > 2 * pad && box.width - x > 2 * pad && list.scrollHeight <= list.clientHeight + 1;
      node.classList.toggle("is-cut", on);
      if (!on) return;
      const by = node.getBoundingClientRect();
      shape.style.left = `${box.left - by.left}px`;
      shape.style.top = `${box.top - by.top}px`;
      line.setAttribute(
        "d",
        cutCard({ w: box.width, h: box.height }, { x, y }, Number.parseFloat(css.borderTopLeftRadius)),
      );
    },
    /** What is free over the page count (px), none where it is not over the card. */
    above: () => over.offsetTop,
    /** Shows the pages of `it` with page `cur` (0-based) on show and `counted` over them; none hides it. @param {Item | null} it @param {number} cur @param {"rail" | "scroll"} as @param {string} [counted] */
    show(it, cur, as, counted = "") {
      node.hidden = !it;
      if (!it) return item ? clear() : undefined;
      const focused = list.contains(document.activeElement);
      if (item?.id !== it.id || item.pages !== it.pages || place !== as) {
        clear();
        [place, item] = [as, it];
        node.setAttribute("aria-label", it.glyph === "deck" ? V.slides : V.pages);
        list.append(before, after);
      }
      count.textContent = counted;
      if (at === cur) return fill();
      mark(cur);
      reveal();
      if (focused) rows.get(cur)?.focus({ preventScroll: true });
    },
  };
}
