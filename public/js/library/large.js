// The Library's large view: one item as large as fits, over the whole window, paged and stepped from the keyboard. The frame is
// large-view.js's; here is what only the Library adds to it: the dialog, its place in the list and in the history, what is done
// with a file, and presenting, which is the viewer's own (viewer-present.js): the stage goes full screen on black, Stop
// Presenting near the top edge or on a tap.
/** @import {Item} from "./tree.js" */

import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { V } from "../core/copy-library-pane.js";
import { bindModal, closeButton } from "../core/modal.js";
import { LOW } from "../core/placement.js";
import { el, icon } from "../core/ui.js";
import { isText } from "../shared/formats.js";
import { playerOf } from "../shared/links.js";
import { createPresenter } from "../viewer-present.js";
import { chosen } from "./chosen.js";
import { perform, register } from "./commands.js";
import { actsOf } from "./item-acts.js";
import { createLargeView } from "./large-view.js";
import { download } from "./links.js";
import { boxMedia, dropDecks } from "./media.js";
import { MENU_ICONS } from "./menu-icons.js";
import { moduleOn, settleModule, stopModule } from "./module-view.js";
import { select } from "./picks.js";
import { sourceOf, viewable } from "./source.js";
import { choosing, store } from "./state.js";
import { sizeButtons, zoomOf } from "./text-size.js";
import { isLink, orderOf } from "./tree.js";

/** @param {Item} it @returns {number} the pages it turns, 0 when it is not paged */
const pagesOf = (it) => (sourceOf(it).show === "pages" ? it.pages : 0);
const itemOf = () => {
  const { large, tree } = store.get();
  return large ? tree?.byId.get(large) : undefined;
};
const pageOf = (/** @type {Item} */ it) => store.get().slide[it.id] ?? 0;
const isPhone = () => store.get().layout === "phone";
/** Whether the bar is a phone's, at the foot: one item in a low window has it by its side or in the row, or it would be tiny. */
const atFoot = () => isPhone() && innerHeight > LOW;

/** Shows page `to` (0-based) of the item shown. @param {Item} it @param {number} to */
function turnTo(it, to) {
  if (to >= 0 && to < pagesOf(it)) store.set({ slide: { ...store.get().slide, [it.id]: to } });
}

/** @param {string} look @param {string} act @param {string} label @param {string} [arg] */
const button = (look, act, label, arg) =>
  el("button", { class: look, type: "button", "data-act": act, ...(arg && { "data-arg": arg }) }, [label]);
/** Download, whose word gives way to its icon where the row has no room for it. @param {string} look @param {string} label */
const saveButton = (look, label) =>
  el(
    "button",
    { class: look, type: "button", "data-act": "large-download", "data-save": "", "aria-label": label, title: label },
    [icon(MENU_ICONS.download), el("span", {}, [label])],
  );

/** A text's letters; another item opens at its own size again. */
const sizes = sizeButtons((n) => {
  view().stay();
  sized(n);
});
let sizedFor = "";
/** @param {number} n */
function sized(n) {
  sizes.show(n);
  view().dialog.style.setProperty("--zoom", zoomOf(n));
}

/** What the bar holds of a file of the library: what is done with it, and Close. @param {Item} it @returns {import("./large-bar.js").Parts} */
function partsOf(it) {
  const { bare, view: list } = store.get();
  const [phone, trash] = [atFoot(), list === "trash"];
  return {
    key: [phone, trash].join(),
    bare,
    make() {
      const acts = actsOf(it, { trash, bare });
      const present = acts.find((a) => a.id === "present");
      // The item is open already: a link's bar leads to its site, a file's saves it.
      const own = acts.find((a) => a.id === "open-tab" || a.id === "download");
      const close = closeButton(V.close, { class: "close rose", title: C.tip(V.close, "Esc") });
      // One dark button in the bar, the last: Present, else the item's own action.
      const look = present ? "btn secondary" : "btn primary";
      const bar = [
        // The large view's own download saves the item it shows.
        ...(own ? [own.id === "download" ? saveButton(look, own.label) : button(look, own.id, own.label, it.id)] : []),
        ...(present ? [button("btn primary", present.id, present.label)] : []),
      ];
      return { apart: isText(it.ext) ? sizes.nodes : [], [phone ? "foot" : "mid"]: bar, end: [close] };
    },
  };
}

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
  const dialog = el("dialog", { "aria-label": V.largeView });
  const large = createLargeView({
    frame: dialog,
    source: {
      item: itemOf,
      pages: pagesOf,
      page: pageOf,
      turn: turnTo,
      media(it, how) {
        // Another item's game, as this one's own is left alone.
        stopModule();
        return boxMedia(it, how);
      },
      parts: partsOf,
      phone: atFoot,
      // Low and narrow, scrolled pages would lie half under the name and the bar: one is seen whole.
      rail: () => (!isPhone() ? "rail" : innerHeight > LOW ? "scroll" : "none"),
      own: (it) => moduleOn(it.id),
      presenting: () => presenter.presenting(),
      motion: () => motion,
      shown(it, cur) {
        if (it.id !== sizedFor) sized(0);
        sizedFor = it.id;
        animate(it, cur);
      },
    },
  });
  const { slideBox, stage, rail } = large;
  const stop = el(
    "button",
    { class: "framed top-pill fm-stop", type: "button", hidden: "", title: C.tip(V.stopPresenting, "Esc") },
    [V.stopPresenting],
  );
  stage.append(stop);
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
    motion?.stop();
    // The window may have changed size while the row on top, which is measured, was away.
    large.place();
    large.placeBar();
    /** @type {HTMLElement | null} */ (dialog.querySelector('[data-act="present"]'))?.focus({ preventScroll: true });
  };
  const presenter = createPresenter({
    view: stage,
    frame: slideBox,
    stops: stop,
    stop,
    ask: (on) => (on ? presenter.present(true) : stopPresenting()),
    parked: () => false,
    hide: () => {},
    dragged: () => large.turn.dragged(),
  });
  dialog.addEventListener("close", () => {
    last = store.get().large ?? last;
    presenter.present(false);
    motion?.stop();
    stopModule();
    sizedFor = "";
    dropDecks("large", new Set());
    rail.clear();
    // Emptied so a YouTube/Vimeo frame or a <video> stops; open() redraws from the cleared id.
    slideBox.replaceChildren();
    slideBox.dataset.item = "";
    store.set({ large: null });
    // Closed by anything but Back: its entry goes, so that the next Back is the list's own.
    if (history.state?.large) history.back();
  });
  return {
    ...large,
    dialog,
    open,
    presenter,
    stopPresenting,
    remember: (/** @type {string} */ id) => (last = id),
  };
}

/** A deck's own transitions and builds while it is presented, once its region is in (null: it did not load). @type {ReturnType<typeof import("./large-motion.js").createMotion> | null | undefined} */
let motion;

/** Whether the library's own answer says that a deck has motion: the list's rows do not carry it, so the first load does not. @param {string} id */
const moves = (id) =>
  (store.get().answer?.files ?? []).some(
    (/** @type {{id: string, derived?: {motion?: true}}} */ f) => f.id === id && !!f.derived?.motion,
  );

/** Presenting a deck that moves: its player follows the page on show. @param {Item} it @param {number} cur */
function animate(it, cur) {
  const { presenter, slideBox, stage, render } = view();
  if (!presenter.presenting() || motion === null || !pagesOf(it) || !moves(it.id)) return;
  if (motion) {
    stage.style.setProperty("--ar", slideBox.style.getPropertyValue("--ar"));
    motion.show(it, cur);
    return;
  }
  void import("./large-motion.js").then(
    (m) => {
      motion ??= m.createMotion({ stage, changed: () => render() });
      render();
    },
    () => {
      motion = null;
    },
  );
}

/**
 * The list follows the item shown: it is the one selected, or a chooser's previewed row (its ticks are never replaced). On
 * the phone it opens without selecting.
 * @param {string} id
 */
function follow(id) {
  const s = store.get();
  if (isPhone()) return;
  if (choosing(s)) store.set({ peek: id });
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
  view().render();
}

/** @param {string} id */
function open(id) {
  const s = store.get();
  const it = s.tree?.byId.get(id);
  if (!it) return;
  if (choosing(s) || !s.sel.has(id)) follow(id);
  store.set({ large: id });
  // An entry of its own, for the same place: Back closes the view and leaves the list where it is. A file the page opened
  // by itself, by its address, has none: Back leads to where the visitor came from.
  if (!s.chooser && !history.state?.large && navigator.userActivation?.hasBeenActive !== false)
    history.pushState({ ...history.state, large: true }, "");
  const v = view();
  v.remember(id);
  // The frame is drawn closed first, then measured again once it shows (a closed dialog measures 0).
  v.slideBox.dataset.item = "";
  v.open();
  v.render(true);
  /** @type {HTMLElement | null} */ (v.dialog.querySelector("[data-close]"))?.focus();
}

const live = () => store.get().large !== null;

// The frame's own keys: Space closes, the arrows turn pages and step files. Presenting, every one only turns pages.
view().dialog.addEventListener("keydown", (e) => {
  const v = view();
  const it = itemOf();
  const pages = it ? pagesOf(it) : 0;
  /** @type {Record<string, () => void>} */
  const keys = {
    ...v.keys(stepFile),
    ...(it && pages && { Home: () => turnTo(it, 0), End: () => turnTo(it, pages - 1) }),
    " ": () => (v.presenter.presenting() ? v.turn.go(1) : v.dialog.close()),
    // Full screen takes Esc itself; where it was refused, Esc ends presenting and leaves the view open.
    ...(v.presenter.presenting() && { Escape: v.stopPresenting }),
  };
  const run = keys[e.key];
  const from = /** @type {Element} */ (e.target);
  // A menu over the view and a film keep their own keys, and the browser its chords (Command and Left is Back).
  if (!run || e.metaKey || e.ctrlKey || e.altKey || from.closest('[role="menu"]')) return;
  if (from.closest("video, .fm-module") && e.key !== "Escape") return;
  e.preventDefault();
  run();
});
// Space opens and closes once a press: held down, it would do both in turn, here and on the row the focus goes back to.
addEventListener(
  "keydown",
  (e) => {
    const from = /** @type {Element} */ (e.target);
    if (e.key !== " " || !e.repeat || view().presenter.presenting()) return;
    if (!from.matches(".fm-row") && (!from.closest(".fm-large") || from.closest("video, .fm-module"))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  },
  true,
);
// Back closes the view alone (commands.js `restore` finds the list where it was).
addEventListener("popstate", () => live() && view().dialog.close());
store.on(["tree", "slide", "layout"], () => live() && view().render());

register([
  {
    id: "large",
    label: M.cmd.large,
    keys: [{ key: " " }],
    when(s, arg) {
      const id = arg ?? s.focus ?? chosen(s)[0];
      const it = id ? s.tree?.byId.get(id) : undefined;
      return !!it && !it.isFolder;
    },
    run(arg, host) {
      const s = store.get();
      const id = arg ?? s.focus ?? chosen(s)[0];
      const it = id ? s.tree?.byId.get(id) : undefined;
      if (!it || s.large === it.id) return;
      // A video link plays in the large view; any other link is its site, in a tab.
      if (isLink(it)) return playerOf(it.url ?? "") ? open(it.id) : perform("open-tab", it.id, host);
      // Only what bloop can show whole gets the large view; any other shows its details instead (the pane, or the sheet).
      if (viewable(it)) open(it.id);
      else perform("info", it.id, host);
    },
  },
  {
    // A thumbnail's page.
    id: "large-page",
    label: V.page(1),
    keys: [],
    when: live,
    run(arg) {
      view().goTo(Number(arg));
    },
  },
  { id: "large-flip", label: V.nextSlide, keys: [], when: live, run: (arg) => view().flip(arg) },
  {
    id: "present",
    label: V.present,
    keys: [],
    // Shown already, or the item a menu points at, which it opens first.
    when: (_s, arg) => live() || arg !== undefined,
    run(arg) {
      const { large, present } = store.get();
      const id = arg ?? large;
      // Where files are chosen for a screen, it is that screen it goes to.
      if (present && id) {
        view().dialog.close();
        return present(id);
      }
      if (arg && large !== arg) open(arg);
      settleModule();
      view().presenter.present(true);
      // Scrolled pages leave the stage undrawn until now.
      view().render();
    },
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
