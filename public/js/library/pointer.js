// The pointer's gestures on the page, loaded on the first press of one (regions.js): the sidebar's and the pane's resize,
// a column's drag by its heading, a long press on the phone and the marquee over the list's free room. A gesture holds
// the pointer on the page, so it follows the pointer across what the page redraws under it, and ends with the button.
import { glide, timing } from "../core/motion.js";
import { byId, el } from "../core/ui.js";
import { movable, moved, placed } from "./col-order.js";
import { spreadColumns } from "./columns.js";
import { perform, pressArg, select } from "./commands.js";
import { columnAt, covered, gestureOf, paneSize, sideSize } from "./gesture.js";
import { savePrefs } from "./prefs.js";
import { keepWidth, setWidth } from "./sizes.js";
import { store } from "./state.js";

/** What `row-press` is run with: what it does (the row menu, menus.js) asks nothing of the page. */
const host = { load() {}, ready: Promise.resolve() };

const LONG_PRESS_MS = 500;
const PRESS_SLOP = 8;
const MARQUEE_SLOP = 6;
const HEAD_SLOP = 4;

/** The release of a gesture or a long press is not a tap: the click that follows it is taken, once. */
let pressed = false;
/** Reads and clears. */
export function consumeLongPress() {
  const was = pressed;
  pressed = false;
  return was;
}

/**
 * Follows one press until its button is up (or a move finds none). `onMove` runs for each move once the pointer is
 * `slop` px from where it went down, `first` on the first; the pointer is held on the page from then, so a press that
 * never moves stays a click. `onUp` is told whether it ever moved.
 * @param {PointerEvent} e @param {number} slop @param {(m: PointerEvent, first: boolean) => void} onMove @param {(moved: boolean) => void} [onUp]
 */
function drag(e, slop, onMove, onUp) {
  const root = document.documentElement;
  const stop = new AbortController();
  let began = false;
  const end = () => {
    stop.abort();
    if (root.hasPointerCapture(e.pointerId)) root.releasePointerCapture(e.pointerId);
    onUp?.(began);
  };
  addEventListener(
    "pointermove",
    (m) => {
      if (!m.buttons) return end();
      if (!began && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < slop) return;
      if (!began) {
        // The pointer may already be up (the module came in late): there is nothing to hold then.
        try {
          root.setPointerCapture(e.pointerId);
        } catch {
          return end();
        }
        getSelection()?.removeAllRanges();
      }
      onMove(m, !began);
      began = true;
    },
    { signal: stop.signal },
  );
  addEventListener("pointerup", end, { signal: stop.signal });
  addEventListener("pointercancel", end, { signal: stop.signal });
}

/** The sidebar follows the edge; dragged under the collapse it hides, and the width kept is the one it had. @param {PointerEvent} e */
function dragSide(e) {
  const left = byId("side").getBoundingClientRect().left;
  let size = sideSize(Number.POSITIVE_INFINITY);
  drag(
    e,
    0,
    (m) => {
      size = sideSize(m.clientX - left);
      if (!size.hidden) setWidth("side", size.width);
      if (size.hidden !== store.get().sideHidden) store.set({ sideHidden: size.hidden });
    },
    (went) => went && keepWidth("side", size.hidden ? null : size.width),
  );
}

/** The pane as the sidebar: dragged under the collapse it closes, and dragged back out in the same drag it returns. @param {PointerEvent} e */
function dragPane(e) {
  const app = byId("app");
  const right = byId("files").parentElement?.getBoundingClientRect().right ?? 0;
  const min = Number.parseFloat(getComputedStyle(app).getPropertyValue("--pane-min"));
  drag(
    e,
    0,
    (m) => {
      const { off, width } = paneSize(right - m.clientX, min);
      if (!off) setWidth("pane", width);
      if (off === store.get().paneOn) store.set({ paneOn: !off });
    },
    (went) => went && keepWidth("pane", Number.parseFloat(app.style.getPropertyValue("--pane-w")) || null),
  );
}

/** Where each column's text starts, by row and column: what the eye follows, alignment included. @param {HTMLElement} files */
function textStarts(files) {
  /** @type {Map<string, [HTMLElement, number]>} */
  const at = new Map();
  for (const n of files.querySelectorAll(".fm-c[data-c]")) {
    const range = document.createRange();
    range.selectNodeContents(n.querySelector(".fm-hl") ?? n);
    const id = /** @type {HTMLElement | null} */ (n.closest("[data-id]"))?.dataset.id ?? "head";
    at.set(`${id}|${/** @type {HTMLElement} */ (n).dataset.c}`, [
      /** @type {HTMLElement} */ (n),
      range.getBoundingClientRect().left,
    ]);
  }
  return at;
}

/**
 * Redraws by `change`, each column's text gliding from where it showed to its new place and alignment (the last shown
 * reads from the right), never jumping. A glide adds to the cell's own offset (the carried column's, at the pointer),
 * and one still running is dropped once read, as the new one starts from where it showed.
 * @param {HTMLElement} files @param {() => void} change
 */
function slide(files, change) {
  const was = textStarts(files);
  change();
  for (const n of files.querySelectorAll(".fm-c[data-c]"))
    for (const a of n.getAnimations()) if (a.id === "glide") a.cancel();
  const opts = { ...timing("--dur-col"), id: "glide", composite: /** @type {const} */ ("add") };
  for (const [key, [n, x]] of textStarts(files)) {
    const from = was.get(key)?.[1] ?? x;
    glide(n, { left: from, top: 0, width: 0, height: 0 }, { left: x, top: 0, width: 0, height: 0 }, false, opts);
  }
}

/** The shown columns the account may place. */
const shownNow = () => movable(store.get().view, store.get().cols);

/**
 * Finder's header drag: the column, heading and cells, follows the pointer within the columns' span. It takes a
 * neighbour's place the moment its leading edge passes that one's middle, saved and redrawn then, so widths and
 * alignment change under the pointer, not on release. A press that never passes the slop is the sort's click, and a
 * drag's own click is taken. Columns hidden for width keep their place.
 * @param {PointerEvent} e @param {HTMLElement} cell
 */
function dragHead(e, cell) {
  const [files, c] = [byId("files"), cell.dataset.c ?? ""];
  const grab = e.clientX - cell.getBoundingClientRect().left;
  const before = store.get().cols;
  // Read again every move: a place taken redraws the list, so the elements and rects from before are gone.
  const heads = () =>
    [...files.querySelectorAll(".fm-head .fm-cols > [data-c]")]
      .filter(
        (h) =>
          shownNow().includes(/** @type {HTMLElement} */ (h).dataset.c ?? "") &&
          /** @type {HTMLElement} */ (h).offsetWidth,
      )
      .map((h) => /** @type {HTMLElement} */ (h));
  const cells = () => files.querySelectorAll(`.fm-c[data-c="${c}"]`);
  if (heads().length < 2) return;
  // A column's place at rest, by layout offsets: they leave out the carried one's offset and the others' glides, which a
  // client rect counts, and a place measured mid-glide would be passed back at once.
  const place = (/** @type {HTMLElement} */ h) => ({
    left: (h.offsetParent?.getBoundingClientRect().left ?? 0) + h.offsetLeft,
    width: h.offsetWidth,
  });
  drag(
    e,
    HEAD_SLOP,
    (m) => {
      files.classList.add("fm-col-drag");
      const hs = heads();
      const places = hs.map(place);
      const i0 = hs.findIndex((h) => h.dataset.c === c);
      const [first, last] = [places[0], places.at(-1)];
      const at = places[i0];
      if (!first || !last || !at) return;
      const left = Math.min(last.left + last.width - at.width, Math.max(first.left, m.clientX - grab));
      // the carried column at the pointer, in its place after any redraw
      const carry = () => {
        const now = heads().find((h) => h.dataset.c === c);
        const by = left - (now ? place(now).left : left);
        for (const n of cells()) {
          /** @type {HTMLElement} */ (n).style.setProperty("translate", `${by}px 0`);
          n.classList.add("is-dragged");
        }
      };
      const to = columnAt(places, i0, left);
      if (to === i0) return carry();
      slide(files, () => {
        store.set({
          cols: placed(
            store.get().cols,
            moved(
              hs.map((h) => h.dataset.c ?? ""),
              c,
              to - i0,
            ),
          ),
        });
        store.flush();
        carry();
      });
    },
    (began) => {
      if (!began) return;
      pressed = true;
      slide(files, () => {
        files.classList.remove("fm-col-drag");
        for (const n of cells()) {
          /** @type {HTMLElement} */ (n).style.removeProperty("translate");
          n.classList.remove("is-dragged");
        }
        spreadColumns(files);
      });
      const now = store.get().cols;
      if (now.join() !== before.join()) void savePrefs({ cols: now }, { cols: before });
    },
  );
}

/**
 * One press, one menu: a press held on a row runs `row-press` (its menu, menus.js), and the click that follows the release is not a click. A
 * context menu event in the same press (Android's long press, Ctrl-click) is the menu: before the timer it cancels the
 * timer, after it is taken.
 * @param {PointerEvent} e @param {HTMLElement} row
 */
function longPress(e, row) {
  const target = /** @type {Element} */ (e.target);
  // The module may have come in after the finger lifted: a touch no longer held is no press.
  if (e.pointerType === "touch" && !target.hasPointerCapture(e.pointerId)) return;
  const [x, y, stop] = [e.clientX, e.clientY, new AbortController()];
  const on = { capture: true, signal: stop.signal };
  let fired = false;
  const end = () => {
    clearTimeout(timer);
    stop.abort();
  };
  const timer = setTimeout(
    () => {
      fired = pressed = true;
      perform("row-press", pressArg(row.dataset.id ?? "", { x, y }), host);
    },
    Math.max(0, LONG_PRESS_MS - (performance.now() - e.timeStamp)),
  );
  addEventListener("pointerup", end, on);
  addEventListener("pointercancel", end, on);
  addEventListener("pointermove", (m) => !fired && Math.hypot(m.clientX - x, m.clientY - y) > PRESS_SLOP && end(), on);
  addEventListener(
    "contextmenu",
    (c) => {
      if (fired) {
        c.preventDefault();
        c.stopImmediatePropagation();
      }
      end();
    },
    on,
  );
}

/**
 * The band over the list's free room selects the rows it touches (Shift, Cmd or Ctrl keeps the ticks it started with); a
 * press that goes nowhere clears the selection. The rows' rects are read once, when the band first shows, and shifted by
 * the scroll since.
 * @param {PointerEvent} e
 */
function marquee(e) {
  const files = byId("files");
  const add = e.metaKey || e.ctrlKey || e.shiftKey;
  const base = add ? [...store.get().sel] : [];
  const band = el("div", { class: "fm-marquee" });
  /** @type {{id: string, rect: DOMRect}[]} */
  let rows = [];
  let from = [0, 0];
  drag(
    e,
    MARQUEE_SLOP,
    (m, first) => {
      if (first) {
        files.append(band);
        rows = [...files.querySelectorAll(".fm-row")].map((r) => ({
          id: /** @type {HTMLElement} */ (r).dataset.id ?? "",
          rect: r.getBoundingClientRect(),
        }));
        from = [scrollX, scrollY];
      }
      /** @type {[number, number, number, number]} */
      const box = [
        Math.min(e.clientX, m.clientX),
        Math.min(e.clientY, m.clientY),
        Math.max(e.clientX, m.clientX),
        Math.max(e.clientY, m.clientY),
      ];
      const area = files.getBoundingClientRect();
      const put = { left: box[0] - area.left, top: box[1] - area.top, width: box[2] - box[0], height: box[3] - box[1] };
      for (const [k, v] of Object.entries(put)) band.style.setProperty(k, `${v}px`);
      const ids = covered(rows, box, [scrollX - (from[0] ?? 0), scrollY - (from[1] ?? 0)]);
      store.set({ sel: new Set([...base, ...ids]), multi: true });
    },
    (went) => {
      band.remove();
      if (!went && !add) select([]);
    },
  );
}

/** Wires what the gestures leave on the page: the click after one, and a double click on a resize strip. */
export function start() {
  addEventListener("pointerdown", () => (pressed = false), true);
  addEventListener(
    "click",
    (e) => {
      if (!consumeLongPress()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
  addEventListener("dblclick", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest(".fm-edge")) keepWidth("side", null);
    if (target?.closest("#divide")) keepWidth("pane", null);
  });
  return {
    /** The gesture a press starts, if it starts one. @param {PointerEvent} e */
    down(e) {
      const s = store.get();
      const target = e.target instanceof Element ? e.target : null;
      const gesture =
        target && !e.button
          ? gestureOf(target, { phone: s.layout === "phone", trash: s.view === "trash", chooser: s.chooser })
          : null;
      if (gesture === "side" || gesture === "pane" || gesture === "head") e.preventDefault();
      if (gesture === "side") dragSide(e);
      else if (gesture === "pane") dragPane(e);
      else if (gesture === "head") dragHead(e, /** @type {HTMLElement} */ (target?.closest("[data-c]")));
      else if (gesture === "press") longPress(e, /** @type {HTMLElement} */ (target?.closest(".fm-row")));
      else if (gesture === "band") marquee(e);
    },
  };
}
