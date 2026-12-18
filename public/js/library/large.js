// The large view: one item as large as fits, over the whole window, paged and stepped from the keyboard. The room screen's
// viewer without its side list: logo left, name centered, Close right; the item at its own ratio; Present, the page count
// and Download in one glass bar under it, or at the side where the item leaves room. Presenting is the viewer's own
// (viewer-present.js): the stage goes full screen on black, Stop Presenting near the top edge or on a tap.
/** @import {Item} from "./tree.js" */

import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { V } from "../core/copy-library-pane.js";
import { bindModal } from "../core/modal.js";
import { crossfade, handover } from "../core/motion.js";
import { fit, placeControls } from "../core/placement.js";
import { swipe } from "../core/swipe.js";
import { el } from "../core/ui.js";
import { playerOf } from "../shared/links.js";
import { createPresenter } from "../viewer-present.js";
import { perform, register, select } from "./commands.js";
import { download } from "./links.js";
import { boxMedia, copyOf, dropDecks, shotAt, showPage } from "./media.js";
import { sourceOf, viewable } from "./source.js";
import { store } from "./state.js";
import { isLink, orderOf } from "./tree.js";

/** @param {Item} it @returns {number} the pages it turns, 0 when it is not paged */
const pagesOf = (it) => (sourceOf(it).show === "pages" ? it.pages : 0);
const itemOf = () => {
  const { large, tree } = store.get();
  return large ? tree?.byId.get(large) : undefined;
};
const pageOf = (/** @type {Item} */ it) => store.get().slide[it.id] ?? 0;

/** The frame, drawn once and kept: the stage may be full screen, and replacing it would end that. */
const view = (() => {
  /** @type {ReturnType<typeof build> | null} */
  let built = null;
  return () => {
    built ??= build();
    return built;
  };
})();

function build() {
  const title = el("h2");
  const end = el("span", { class: "fm-large-end" });
  // The page's own logo (#b-home); a page without one (the phone's chooser) leaves the corner empty.
  const home = document.getElementById("b-home");
  const logo = el("span", { class: "framed fm-logo" }, home ? [...home.cloneNode(true).childNodes] : []);
  const slideBox = el("div", { class: "fm-slide" });
  const stop = el(
    "button",
    { class: "framed fm-stop", type: "button", hidden: "", title: C.tip(V.stopPresenting, "Esc") },
    [V.stopPresenting],
  );
  const stage = el("div", { class: "fm-stage" }, [slideBox, stop]);
  const controls = el("div", { class: "fm-controls glass" });
  const dialog = el("dialog", { class: "fm-large", "aria-label": V.largeView }, [
    el("div", { class: "fm-large-top" }, [logo, title, end]),
    stage,
    controls,
  ]);
  let last = "";
  const open = bindModal(dialog, {
    keep: true,
    light: false,
    opener: () => document.querySelector(`.fm-row[data-id="${CSS.escape(last)}"]`),
  });
  // The bar is drawn again on a layout change, so the button that started presenting may be gone: focus goes back to
  // the one drawn now.
  const stopPresenting = () => {
    presenter.present(false);
    /** @type {HTMLElement | null} */ (dialog.querySelector('[data-act="present"]'))?.focus({ preventScroll: true });
  };
  const presenter = createPresenter({
    view: stage,
    frame: slideBox,
    stop,
    ask: (on) => (on ? presenter.present(true) : stopPresenting()),
    parked: () => false,
    hide: () => {},
    dragged: () => turn.dragged(),
  });
  const turn = swipe(dialog, {
    box: slideBox,
    face: () => slideBox.querySelector(":scope > canvas:not(.ghost)"),
    ghost(d) {
      const it = itemOf();
      const shot = it && shotAt("large", it.id, pageOf(it) + d + 1);
      return shot?.ready ? copyOf(shot.node) : null;
    },
    can(d) {
      const it = itemOf();
      return !!it && pageOf(it) + d >= 0 && pageOf(it) + d < pagesOf(it);
    },
    step(d) {
      const it = itemOf();
      if (it) turnPage(it, d);
    },
  });
  dialog.addEventListener("close", () => {
    last = store.get().large ?? last;
    presenter.present(false);
    dropDecks("large", new Set());
    // Emptied so a YouTube/Vimeo frame or a <video> stops; open() redraws from the cleared id.
    slideBox.replaceChildren();
    slideBox.dataset.item = "";
    store.set({ large: null });
  });
  return {
    dialog,
    open,
    title,
    end,
    slideBox,
    controls,
    presenter,
    stopPresenting,
    turn,
    remember: (/** @type {string} */ id) => (last = id),
  };
}

/** Steps a page of the item shown. @param {Item} it @param {number} d */
function turnPage(it, d) {
  const to = pageOf(it) + d;
  if (to >= 0 && to < pagesOf(it)) store.set({ slide: { ...store.get().slide, [it.id]: to } });
}

/**
 * The controls float as a row centered under the item; only where the item reaches down into the row's place (a tall
 * picture filling the stage) and the room beside it holds them do they stand as a column at the bottom right. A text page
 * always leaves the row its room (library-large.css), so it keeps the row.
 */
function place() {
  const { dialog, slideBox } = view();
  if (!dialog.open) return;
  const stage = /** @type {HTMLElement} */ (slideBox.parentElement);
  dialog.classList.remove("is-clear", "is-stacked");
  const cs = getComputedStyle(stage);
  const px = (/** @type {string} */ name) => Number.parseFloat(getComputedStyle(dialog).getPropertyValue(name));
  const w = stage.clientWidth - Number.parseFloat(cs.paddingLeft) - Number.parseFloat(cs.paddingRight);
  const h = stage.clientHeight - Number.parseFloat(cs.paddingTop) - Number.parseFloat(cs.paddingBottom);
  const ar = Number.parseFloat(slideBox.style.getPropertyValue("--ar"));
  if (slideBox.querySelector(".fm-text") || !(ar > 0)) return;
  const inset = px("--inset");
  const where = placeControls(
    { w: Math.min(w, h * ar), h: Math.min(w / ar, h) },
    { w, h },
    { pill: px("--controls-h"), stackW: px("--stack-room") - inset, stackH: 0, inset: 2 * inset, rail: false },
  );
  dialog.classList.toggle("is-clear", where === "under");
  dialog.classList.toggle("is-stacked", where === "right");
}

/**
 * The bar's buttons for the item shown. A chooser's has the page count alone (and on the phone Done): what is done with
 * the item is its page's.
 * @param {Item} it @param {number} n pages @param {boolean} phone @param {boolean} chooser
 */
function controlsOf(it, n, phone, chooser) {
  const dots = n > 1 ? [el("span", { class: "dots" }, [`${pageOf(it) + 1} / ${n}`])] : [];
  const done = el("button", { class: "btn primary", type: "button", "data-close": "" }, [V.done]);
  if (chooser) return phone ? [...dots, done] : dots;
  // One primary per bar: Present leads where the bar has it, else the item's own action.
  const leads = !phone && store.get().view !== "trash" && !isLink(it);
  const tone = phone || leads ? "secondary" : "primary";
  // A link has nothing to download: its bar leads to its site.
  const act = isLink(it)
    ? el("button", { class: `btn ${tone}`, type: "button", "data-act": "open-tab", "data-arg": it.id }, [M.cmd.openTab])
    : el("button", { class: `btn ${tone}`, type: "button", "data-act": "large-download" }, [V.download]);
  const present = el("button", { class: "btn primary", type: "button", "data-act": "present" }, [V.present]);
  if (phone) return [...dots, act, done];
  return [...dots, ...(leads ? [present] : []), act];
}

/** What each bar was last drawn for. @type {WeakMap<HTMLElement, string>} */
const barOf = new WeakMap();

/** The top row's end: Close, or on the phone Present (Done is in the bar). @param {boolean} phone @param {boolean} presentable */
const endOf = (phone, presentable) =>
  phone
    ? presentable
      ? [el("button", { class: "framed", type: "button", "data-act": "present" }, [V.present])]
      : []
    : [
        el("button", { class: "framed rose", type: "button", "data-close": "", title: C.tip(V.close, "Esc") }, [
          V.close,
        ]),
      ];

/** The face of the item before the one being drawn, kept in the box while the incoming page is read. @type {Element | null} */
let held = null;
/** How long the old face stays for an incoming page that is slow (ms), so a name never sits over another item's picture. */
const HOLD = 700;
const MEDIA = "canvas, img, video, .loader";

/**
 * Draws the item in the box. Stepping from one item to another keeps the box's ratio until the incoming face reports its
 * own (a deck's pages are all alike, so the box never moves), keeps the old face until the incoming page is drawn, and
 * cross-fades the two; reduced motion cuts.
 * @param {Item} it @param {number} cur
 */
function swapItem(it, cur) {
  const { slideBox } = view();
  const changed = slideBox.dataset.item !== it.id;
  const prev = slideBox.dataset.item
    ? (held ?? (changed ? slideBox.querySelector(":scope > :is(canvas, img, video):not(.ghost)") : null))
    : null;
  slideBox.dataset.item = it.id;
  const nodes = boxMedia(it, { large: true, slide: cur, repaint: () => render(true) });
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
  slideBox.replaceChildren(...nodes, ...(fade && prev ? [prev] : []));
  if (fade && prev && face) crossfade([/** @type {HTMLElement} */ (face)], [/** @type {HTMLElement} */ (prev)]);
}

/** What shows: the title, the item in its box, and the bar. A step redraws these only; the frame stays. @param {boolean} [force] */
function render(force = false) {
  const it = itemOf();
  const { dialog, title, end, slideBox, controls } = view();
  if (!it || !dialog.open) return;
  const s = store.get();
  const n = pagesOf(it);
  const cur = Math.min(pageOf(it), Math.max(n - 1, 0));
  const phone = s.layout === "phone";
  title.textContent = it.name;
  title.title = it.name;
  const same = slideBox.dataset.item === it.id && !force;
  if (!held && slideBox.dataset.item === it.id && slideBox.querySelector(".fm-flip"))
    showPage(slideBox, it, cur, true, render);
  else if (!same || force) swapItem(it, cur);
  // The bar and the end of the top row are redrawn when what they hold changes, not at every step, so focus stays on them.
  const sig = [it.id, n, phone, s.view, s.chooser].join();
  if (sig !== barOf.get(controls)) {
    barOf.set(controls, sig);
    end.replaceChildren(...endOf(phone, !s.chooser && s.view !== "trash" && !isLink(it)));
    controls.replaceChildren(...controlsOf(it, n, phone, s.chooser));
    // A chooser's single page leaves the bar nothing to hold.
    controls.hidden = controls.childElementCount === 0;
  } else {
    const dots = controls.querySelector(".dots");
    if (dots) dots.textContent = `${cur + 1} / ${n}`;
  }
  place();
}

/**
 * The list follows the item shown: it is the one selected, or a chooser's previewed row (its ticks are never replaced). On
 * the phone it opens without selecting.
 * @param {string} id
 */
function follow(id) {
  const s = store.get();
  if (s.layout === "phone") return;
  if (s.chooser) store.set({ peek: id });
  else select([id]);
}

/** Steps to the next or previous item that can be shown, in the list's order. @param {number} d */
function stepFile(d) {
  const s = store.get();
  const list = orderOf(s).filter((id) => {
    const it = s.tree?.byId.get(id);
    return it && viewable(it);
  });
  const next = list[list.indexOf(s.large ?? "") + d];
  if (!next) return;
  const it = s.tree?.byId.get(next);
  const pages = it ? pagesOf(it) : 0;
  store.set({ large: next, slide: { ...s.slide, [next]: d < 0 ? Math.max(pages - 1, 0) : 0 } });
  follow(next);
  view().remember(next);
  render();
}

/** @param {string} id */
function open(id) {
  const s = store.get();
  const it = s.tree?.byId.get(id);
  if (!it) return;
  if (s.chooser || !s.sel.has(id)) follow(id);
  store.set({ large: id });
  const v = view();
  v.remember(id);
  // The frame is drawn closed first, then measured again once it shows (a closed dialog measures 0).
  v.slideBox.dataset.item = "";
  v.open();
  render(true);
  /** @type {HTMLElement | null} */ (v.dialog.querySelector("[data-close]"))?.focus();
}

const live = () => store.get().large !== null;

// The frame's own keys: Space closes, the arrows turn pages and step files. Presenting, Space never closes the view behind
// the stage.
view().dialog.addEventListener("keydown", (e) => {
  const v = view();
  /** @type {Record<string, () => void>} */
  const keys = {
    " ": () => !v.presenter.presenting() && v.dialog.close(),
    ArrowLeft: () => v.turn.go(-1),
    ArrowRight: () => v.turn.go(1),
    ArrowUp: () => stepFile(-1),
    ArrowDown: () => stepFile(1),
    // Full screen takes Esc itself; where it was refused, Esc ends presenting and leaves the view open.
    ...(v.presenter.presenting() && { Escape: v.stopPresenting }),
  };
  const run = keys[e.key];
  const from = /** @type {Element} */ (e.target);
  // A film keeps its own keys.
  if (!run || (from.closest("video") && e.key !== "Escape")) return;
  e.preventDefault();
  run();
});
store.on(["tree", "slide", "layout"], () => live() && render());
// The elements the stage lays out change shape when the picture does: the bar re-places itself.
fit.add(view().slideBox, place);

register([
  {
    id: "large",
    label: M.cmd.large,
    keys: [{ key: " " }],
    when(s, arg) {
      const id = arg ?? s.focus ?? [...s.sel][0];
      const it = id ? s.tree?.byId.get(id) : undefined;
      return !!it && !it.isFolder;
    },
    run(arg, host) {
      const s = store.get();
      const id = arg ?? s.focus ?? [...s.sel][0];
      const it = id ? s.tree?.byId.get(id) : undefined;
      if (!it || s.large === it.id) return;
      // A video link plays in the large view; any other link is its site, in a tab.
      if (isLink(it)) return playerOf(it.url ?? "") ? open(it.id) : perform("open-tab", it.id, host);
      // Only what bloop can show whole gets the large view; any other shows its details instead (the pane, or the sheet).
      if (viewable(it)) open(it.id);
      else perform("info", it.id, host);
    },
  },
  { id: "large-flip", label: V.nextSlide, keys: [], when: live, run: (arg) => view().turn.go(Number(arg)) },
  {
    id: "present",
    label: V.present,
    keys: [],
    when: live,
    run: () => view().presenter.present(true),
  },
  {
    id: "large-download",
    label: F.cmd.open,
    keys: [],
    when: live,
    run() {
      const id = store.get().large;
      if (id) void download(id);
    },
  },
]);
