// The dock: the path strip over the one glass bar. A bar is a list of command ids, each button read from the commands
// table (its label, its key, whether it applies), so the buttons, the menus and the keyboard never disagree. The strip
// folds its oldest folders into "…" for room, and the dock tells the page how much room to keep below the list.
/** @import {State} from "./state.js" */
/** @import {Button} from "./bar-button.js" */

import { C } from "../core/copy-library-chrome.js";
import { settleDock } from "../core/dock.js";
import { fade, glide, timing } from "../core/motion.js";
import { fit } from "../core/placement.js";
import { byId, el } from "../core/ui.js";
import { buttonEl, faceOf, fitSteps } from "./bar-button.js";
import { shownOf } from "./chosen.js";
import { CHROME_ICONS } from "./chrome-icons.js";
import { commandById, go, mayRun, register } from "./commands.js";
import { GLYPHS, glyphsOf } from "./glyph.js";
import { createKeyed } from "./keyed.js";
import { select } from "./picks.js";
import { isTop, pathOf } from "./places.js";
import { insetPx, room, tokenPx } from "./room.js";
import { choosing, picking, searching, sideShown, store } from "./state.js";
import { onPage, orderOf, PAGE, placeName, placeOf } from "./tree.js";

const glyph = glyphsOf({ ...GLYPHS, ...CHROME_ICONS });

/** The bars: the list's view and what adds to it, the selection's, Trash's and a ticked Trash's. @type {Record<string, Button[]>} */
const BARS = {
  files: [
    { id: "side", icon: "panel-left", step: 0, apart: true, only: "phone" },
    { id: "bar-more", icon: "ellipsis", step: 0, only: "phone" },
    { id: "select", icon: "square-check", step: 4, only: "phone" },
    { id: "new-folder", icon: "folder-plus", step: 3, only: "desktop" },
    { id: "add-link", icon: "link", step: 2, only: "desktop" },
    { id: "new-module", icon: "plus", step: 2, only: "desktop", offered: true },
    { id: "upload", icon: "upload", step: 4, tone: "ink" },
  ],
  selection: [
    { id: "trash", icon: "trash-2", step: 1, apart: true, tone: "rose", only: "desktop" },
    { id: "sel-more", icon: "ellipsis", step: 0, only: "phone" },
    { id: "select-all", icon: "square-check", step: 4 },
    { id: "move", icon: "folder-input", step: 2, only: "desktop" },
    { id: "done", tone: "ink" },
  ],
  // Where files are chosen to be shown, wider than a phone: the same, with all or none in Done's place, as the page's own act
  // is what ends it.
  picked: [
    { id: "trash", icon: "trash-2", step: 1, apart: true, tone: "rose" },
    { id: "move", icon: "folder-input", step: 2 },
    { id: "clear-selection", icon: "x", step: 4 },
    { id: "select-all", icon: "square-check", step: 4, tone: "ink" },
  ],
  // A phone's where files are chosen to be shown: what adds, and the page's own act (`act`), which else stands in its top
  // row; what is done with the ticked is More's. Wider, the bars are the Library's.
  chooser: [
    { id: "side", icon: "panel-left", step: 0, apart: true },
    { id: "bar-more", icon: "ellipsis", step: 0 },
    { id: "add", icon: "plus", step: 4, offered: true },
    { id: "act" },
  ],
  // A public page's: nothing to add, so what picks and what is done with the picked.
  guest: [
    { id: "sort-menu", icon: "arrow-up-down", step: 3, only: "phone" },
    { id: "select", icon: "square-check", step: 4, only: "phone" },
  ],
  "guest-selection": [
    { id: "select-all", icon: "square-check", step: 4 },
    { id: "download", icon: "download", step: 3 },
    { id: "save", icon: "folder-input", step: 2, offered: true },
    { id: "done", tone: "ink" },
  ],
  // What is moving leads (`n`, the count), then Cancel, a folder to move into, and Move Here where it may land.
  move: [
    { id: "n" },
    { id: "move-cancel", icon: "x", step: 4 },
    { id: "new-folder", icon: "folder-plus", step: 3 },
    { id: "move-here", tone: "ink", offered: true },
  ],
  trash: [
    { id: "side", icon: "panel-left", step: 0, apart: true, only: "phone" },
    { id: "select", icon: "square-check", step: 4, only: "phone" },
    { id: "empty-trash", tone: "rose" },
  ],
  "trash-selection": [
    { id: "restore", apart: true, only: "desktop" },
    { id: "sel-more", icon: "ellipsis", step: 0, only: "phone" },
    { id: "select-all", icon: "square-check", step: 4 },
    { id: "delete-now", tone: "rose", only: "desktop" },
    { id: "done", tone: "ink", only: "phone" },
  ],
};

register([
  {
    // The strip's last part, an item shown away from its folder: opens the folder with the item selected.
    id: "reveal",
    label: C.showInFolder,
    keys: [],
    when: (s, arg) => arg !== undefined && s.tree?.byId.has(arg) === true,
    run(arg) {
      const item = arg === undefined ? undefined : store.get().tree?.byId.get(arg);
      if (!item) return;
      go("files", item.parent);
      select([item.id]);
    },
  },
]);

/** The item whose home the strip shows, away from a folder's own list: the one selected item of Recents or a type (Finder); a trashed item has none. @param {State} s */
const locating = (s) =>
  (s.view === "files" && !searching(s)) || s.view === "trash" || shownOf(s).length !== 1
    ? null
    : (s.tree?.byId.get(shownOf(s)[0] ?? "") ?? null);

/** The folders from the top to `folder`: All Files as null, or Your Page where it starts there. @param {State} s @param {string | null} folder @returns {(string | null)[]} */
function folderIds(s, folder) {
  const ids = folder === null ? [] : pathOf(s.tree, folder);
  return [onPage(s.tree, folder) ? PAGE : null, ...ids];
}

const pathIds = (/** @type {State} */ s) => {
  const item = locating(s);
  return folderIds(s, item ? item.parent : placeOf(s));
};
/** Whether there is a place to show: a folder below the top, or an item away from its folder. @param {State} s */
const showsPath = (s) => locating(s) !== null || (s.view === "files" && !isTop(placeOf(s)) && !searching(s));

/** The strip, `fold` of the folders after All Files behind "…", the oldest first. @param {State} s @param {number} fold */
function pathNav(s, fold) {
  const it = locating(s);
  const ids = pathIds(s);
  const folded = ids.slice(1, 1 + fold);
  const parts = folded.length ? [ids[0], "…", ...ids.slice(1 + fold)] : ids;
  const kids = parts.flatMap((id, i) => {
    const last = i === parts.length - 1;
    const part =
      id === "…"
        ? el(
            "button",
            {
              type: "button",
              "data-act": "fold",
              "data-arg": folded.join(","),
              "aria-label": C.nMoreFolders(folded.length),
              title: C.nMoreFolders(folded.length),
              "aria-haspopup": "menu",
            },
            ["…"],
          )
        : el(
            "button",
            {
              type: "button",
              "data-act": "nav",
              "data-arg": id ?? "root",
              "data-drop": id ?? "root",
              ...(!it && last ? { "aria-current": "location" } : {}),
            },
            [placeName(s, id ?? null)],
          );
    return i ? [glyph("chevron-right"), part] : [part];
  });
  if (it)
    kids.push(
      glyph("chevron-right"),
      el(
        "button",
        {
          type: "button",
          "data-act": "reveal",
          "data-arg": it.id,
          "aria-current": "page",
          title: `${it.name}: ${C.showInFolder}`,
        },
        [it.name],
      ),
    );
  return el("nav", { class: "fm-path glass", "aria-label": C.path }, kids);
}

/** @param {Element} nav */
const cut = (nav) => [...nav.querySelectorAll("button")].some((b) => b.scrollWidth > b.clientWidth);

/**
 * How wide the strip may be: centered on the window, it keeps a gap clear of the docked sidebar and the pane wherever they
 * reach down to its height (a short sidebar leaves the room under it free), else an inset from the window's edges. Under
 * the pane it would cost the pane its height, so it keeps left of the pane while that leaves it a minimum.
 * @param {State} s @param {HTMLElement} dock @param {Element} nav
 */
function roomOf(s, dock, nav) {
  const [gap, margin, min] = [tokenPx(dock, "--path-gap"), tokenPx(dock, "--path-margin"), tokenPx(dock, "--path-min")];
  const [width, top] = [room().clientWidth, nav.getBoundingClientRect().top];
  const reaches = (/** @type {Element} */ box) => box.getBoundingClientRect().bottom > top;
  const pane = /** @type {HTMLElement | null} */ (document.querySelector(".fm-right"));
  const from =
    sideShown(s) && s.layout === "wide" && reaches(byId("side"))
      ? byId("side").getBoundingClientRect().right + gap
      : margin / 2;
  const clear =
    pane && !pane.hidden && s.paneOn && shownOf(s).length > 0 && s.layout !== "phone" && reaches(pane)
      ? 2 * (width / 2 - insetPx() - pane.offsetWidth - gap)
      : Number.POSITIVE_INFINITY;
  return Math.min(2 * (width / 2 - from), width - margin, clear >= min ? clear : Number.POSITIVE_INFINITY);
}

/** Which bar the state is in front of. @param {State} s */
function barOf(s) {
  if (s.guest) return picking(s) ? "guest-selection" : "guest";
  if (s.moving) return "move";
  if (choosing(s) && s.layout === "phone") return "chooser";
  if (s.view === "trash") return s.sel.size || s.selmode ? "trash-selection" : "trash";
  // Where files are chosen Select is on from the start: the bar of the selection comes with the first tick.
  if (choosing(s)) return picking(s) && s.sel.size ? "picked" : "files";
  return picking(s) ? "selection" : "files";
}

/** The buttons the state shows: what the phone or the desktop has no use for, the add actions the sidebar holds, and Select with no rows to select are left out. @param {State} s */
function buttonsOf(s) {
  const phone = s.layout === "phone";
  return (BARS[barOf(s)] ?? []).filter(
    (b) =>
      (b.only === undefined || (b.only === "phone") === phone) &&
      !s.docked.has(b.id) &&
      (b.id === "act" || b.id === "n" || mayRun(s, b.id)) &&
      // An empty list: nothing to select, and where files are chosen its one row is already Add Files (list.js).
      !(
        (/^select/.test(b.id) || (b.id === "upload" && choosing(s) && s.view === "files" && !searching(s))) &&
        !s.loading &&
        orderOf(s).length === 0
      ) &&
      !((b.offered || s.bare) && b.id !== "act" && !commandById(b.id)?.when(s, undefined)),
  );
}

/** The scale a bar's button grows in from and fades out to. */
const BAR_POP = 0.85;

/** Where each bubble and button of the bar stands, keyed by bubble and by action, read before a repaint. @param {HTMLElement} dock */
function barPlaces(dock) {
  /** @type {Map<string, {el: HTMLElement, r: DOMRect, bubble?: string}>} */
  const at = new Map();
  for (const b of dock.querySelectorAll("[data-bubble]")) {
    const bubble = /** @type {HTMLElement} */ (b).dataset.bubble ?? "";
    at.set(`bubble:${bubble}`, { el: /** @type {HTMLElement} */ (b), r: b.getBoundingClientRect() });
    for (const x of b.querySelectorAll(":scope > [data-act]"))
      at.set(/** @type {HTMLElement} */ (x).dataset.act ?? "", {
        el: /** @type {HTMLElement} */ (x),
        r: x.getBoundingClientRect(),
        bubble,
      });
  }
  return at;
}

/** The old node, left where it stood over `parent` and faded out (a removed button inside its bubble, a removed bubble in the row), so nothing vanishes in a frame. @param {{el: HTMLElement, r: DOMRect}} gone @param {Element} parent */
function fadeAway({ el: node, r }, parent) {
  const p = parent.getBoundingClientRect();
  node.removeAttribute("data-act");
  node.inert = true;
  const put = {
    position: "absolute",
    margin: "0",
    "pointer-events": "none",
    left: `${r.left - p.left}px`,
    top: `${r.top - p.top}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
  };
  for (const [k, v] of Object.entries(put)) node.style.setProperty(k, v);
  parent.append(node);
  fade(node, true, timing("--dur-float"), BAR_POP);
}

/**
 * The same bar gaining or losing buttons: each bubble glides to its new place and width, the buttons that stay slide with
 * it, a new one fades and grows in, a gone one fades out where it stood (`was`, from barPlaces).
 * @param {HTMLElement} dock @param {ReturnType<typeof barPlaces>} was
 */
function morphBar(dock, was) {
  const opts = timing();
  const seen = new Set();
  const grow = (/** @type {HTMLElement} */ node) => fade(node, false, timing("--dur-float"), BAR_POP);
  for (const b of dock.querySelectorAll("[data-bubble]")) {
    const bubble = /** @type {HTMLElement} */ (b);
    const [old, now] = [was.get(`bubble:${bubble.dataset.bubble}`), bubble.getBoundingClientRect()];
    if (!old) {
      grow(bubble);
      continue;
    }
    seen.add(`bubble:${bubble.dataset.bubble}`);
    // Each button's offset in the bubble, read before the bubble's own animation moves them all.
    const kids = [...bubble.querySelectorAll(":scope > [data-act]")].map(
      (x) => /** @type {[HTMLElement, number]} */ ([x, x.getBoundingClientRect().left - now.left]),
    );
    // Clipped while it resizes, so a button arriving at its new place never shows outside a bubble still narrow.
    const run = glide(bubble, old.r, now, true, opts);
    if (run) {
      bubble.style.setProperty("overflow", "clip");
      run.finished.then(
        () => bubble.style.removeProperty("overflow"),
        () => {},
      );
    }
    for (const [x, offset] of kids) {
      const o = was.get(x.dataset.act ?? "");
      if (!o || o.bubble !== bubble.dataset.bubble) {
        grow(x);
        continue;
      }
      seen.add(x.dataset.act ?? "");
      glide(x, { ...now, left: o.r.left - old.r.left }, { ...now, left: offset }, false, opts);
    }
  }
  // After the bubbles' animations start, so a parent's rect is where it stands on the first frame.
  for (const [key, o] of was) {
    const home =
      o.bubble === undefined ? dock.querySelector(".fm-bars") : dock.querySelector(`[data-bubble="${o.bubble}"]`);
    if (!seen.has(key) && home) fadeAway(o, home);
  }
}

/**
 * Mounts the dock into #dock and keeps `--dock-h` (the room the list keeps below it) and `--toast-lift` (where a toast
 * stands over it) true to its height.
 * @param {ReturnType<typeof import("./state.js").createStore>} state
 */
export function mountDock(state) {
  const [dock, app] = [byId("dock"), byId("app")];
  const parts = createKeyed();
  const bars = el("div", { class: "fm-bars" });
  /** What a view puts over the bars itself (page-confirm.js); empty it takes no room. */
  const slot = byId("dock-slot");
  const bubbles = createKeyed();
  const buttons = createKeyed();
  /** How many folders the strip last folded, for which place: a repaint of the same place starts from there. */
  let folded = { count: 0, place: "" };
  /** Which bar was drawn and its buttons, so a change of buttons within one bar is told from another bar. */
  let [barKind, barIds] = ["", ""];
  dock.hidden = false;

  /** @param {State} s */
  function paintBars(s) {
    const kind = barOf(s);
    const shown = buttonsOf(s);
    const ids = shown.map((b) => b.id).join();
    // The same bar gaining or losing buttons moves (Select once the rows load); another bar replaces it whole.
    const was = barKind === kind && barIds !== ids ? barPlaces(dock) : null;
    [barKind, barIds] = [kind, ids];
    /** @type {Map<string, Element[]>} */
    const groups = new Map();
    for (const b of shown) {
      const face = faceOf(b, s);
      const key = b.apart ? b.id : "main";
      groups.set(key, [...(groups.get(key) ?? []), buttons.get(`${kind}:${b.id}`, face, () => buttonEl(face))]);
    }
    // Read before a bubble that stays takes its new buttons.
    const held = bars.contains(document.activeElement);
    const nodes = [...groups].map(([key, kids]) => {
      const bubble = bubbles.get(key, 0, () =>
        el("div", { class: "fm-bar glass", role: "toolbar", "data-bubble": key }),
      );
      buttons.apply(bubble, kids);
      return bubble;
    });
    bubbles.apply(bars, nodes);
    buttons.done();
    bubbles.done();
    // The button that had the focus went with its bar (Move Here, Cancel): the list has it next, at its Tab stop.
    if (held && !bars.contains(document.activeElement))
      /** @type {HTMLElement | null} */ (
        document.querySelector('#list .fm-row[tabindex="0"], #list button.fm-add')
      )?.focus({
        preventScroll: true,
      });
    // The buttons' steps for the room there is, before a move reads where they end.
    fitSteps(bars);
    if (was) morphBar(dock, was);
  }

  /** The strip folds only for room: while a name would truncate, the oldest folder after All Files joins "…"; All Files and the current folder never fold. @param {State} s @param {boolean} fresh the room changed, so the fold is worked out again from none */
  function paintPath(s, fresh) {
    if (!showsPath(s)) {
      parts.apply(dock, [slot, bars]);
      parts.done();
      return;
    }
    const place = JSON.stringify([pathIds(s), locating(s)?.id, s.view]);
    // Showing an item, its own name stays and every folder may fold.
    const most = pathIds(s).length - (locating(s) ? 1 : 2);
    let fold = fresh || place !== folded.place ? 0 : folded.count;
    for (;;) {
      const nav = /** @type {HTMLElement} */ (parts.get("path", [place, fold], () => pathNav(s, fold)));
      parts.apply(dock, [nav, slot, bars]);
      nav.style.setProperty("max-width", `${roomOf(s, dock, nav)}px`);
      if (fold >= most || !cut(nav)) break;
      fold++;
    }
    folded = { count: fold, place };
    parts.done();
  }

  /**
   * The room the right column keeps at its foot: clear of only the dock's parts that reach under it (a bar wider than the
   * list, never the path strip above it), so a lone Upload under the list leaves the pane the window's full height.
   * `--dock-h`'s pad is the list's scroll room, not the pane's. Only the column's last card can meet a bar, so the column's
   * resting left edge (a sliding pane's rect has not reached it) and that card's offset in it say where a bar overlaps.
   * @param {number} height the dock's
   */
  function rightFoot(height) {
    const col = /** @type {HTMLElement | null} */ (document.querySelector(".fm-right"));
    if (!col || !height) return "var(--inset)";
    const last = col.lastElementChild;
    const foot = last?.querySelector(":scope > .glass") ?? last;
    const left = room().clientWidth - insetPx() - col.offsetWidth;
    const footLeft = foot ? left + foot.getBoundingClientRect().left - col.getBoundingClientRect().left : Infinity;
    // Each part's height above the dock's foot by layout offsets: a bar rising in is still moving.
    const under = [...dock.children].filter((c) =>
      [...c.children].some((n) => n.getBoundingClientRect().right > footLeft),
    );
    const rise = Math.max(0, ...under.map((c) => height - /** @type {HTMLElement} */ (c).offsetTop));
    return rise ? `calc(${rise}px + 2 * var(--inset) + env(safe-area-inset-bottom))` : "var(--inset)";
  }

  /** Keeps the page's room for the dock, and the pane's, true to its height. */
  function settle() {
    app.style.setProperty("--right-foot", rightFoot(settleDock(dock, app)));
  }

  /** @param {State} s @param {boolean} [fresh] */
  function paint(s, fresh = false) {
    paintBars(s);
    paintPath(s, fresh);
    settle();
  }

  state.on(
    [
      "tree",
      "view",
      "folder",
      "space",
      "group",
      "found",
      "sel",
      "peek",
      "selmode",
      "multi",
      "loading",
      "layout",
      "sideOpen",
      "sideHidden",
      "paneOn",
      "docked",
      "moving",
    ],
    (s) => paint(s),
  );
  paint(state.get());
  // The strip's room and the dock's own height follow the window and the dock's size.
  fit.add(room(), () => paint(state.get(), true));
  // Drawn while it was hidden its buttons had no width to fit in: they step anew once it shows.
  fit.add(dock, () => {
    fitSteps(bars);
    settle();
  });
  // Dragging the pane wider moves its foot under a bar: the list gives up that width.
  fit.add(byId("files"), settle);
}
