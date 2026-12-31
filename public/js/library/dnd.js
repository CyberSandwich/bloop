// Drag and drop, loaded when a press on a row, a pin or a type, or a file over the page, first asks for it (regions.js): rows
// onto a folder, the sidebar or Trash, a pin or a type onto its new place, and files from the computer onto a folder or
// the list. One state while a drag lasts; it ends with the drop or the drag.
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { fly } from "../core/motion.js";
import { toast } from "../core/toast.js";
import { byId, el } from "../core/ui.js";
import { TYPES } from "../shared/prefs.js";
import { intake } from "./adding.js";
import { chosen } from "./chosen.js";
import { perform } from "./commands.js";
import { rowOf } from "./drawn.js";
import { dropsOn, edgeSpeed, reorder } from "./gesture.js";
import { MENU_ICONS } from "./menu-icons.js";
import { select } from "./picks.js";
import { crosses } from "./places.js";
import { walk } from "./preflight.js";
import { savePrefs } from "./prefs.js";
import { liveItem, typesHeld } from "./side.js";
import { store } from "./state.js";
import { onPage, placeOf } from "./tree.js";

/** The sidebar's Trash row takes drops as a trash, not a move. */
const TRASH = "trash";
const HOVER_OPEN_MS = 800;
const PIN_PAD = 8;
/** A pinned folder takes a drop in its middle half; above and below it the drop is a place among the pins. */
const FOLDER_MIDDLE = [0.25, 0.75];
const GHOST_PAD = 14;
/** Where files from the computer may land: the list, and the folder targets of the sidebar and the path dock. */
const DESK_ZONES = "#files, #side, #dock";
/** The list's card: files let go on it land in the folder in view; the strip of #files below it is not the list. */
const LIST_CARD = "#list > .list";
const EDGE_PX = 64;
const EDGE_MAX_PX = 18;

/** The sidebar's two ordered blocks: Pinned (rows and pins land in it) and Types (only its own rows, reordered). */
const BLOCKS = { pin: ".fm-pin-h", type: ".fm-type-h" };

/** The ids dragged: the selection, or the one pin or type. @type {string[] | null} */
let dragging = null;
/** A pin or a type is being dragged: it can only land between its block's rows. */
let reordering = false;
/** The block it lands in. @type {"pin" | "type"} */
let block = "pin";
/** The folder taking the drop. @type {HTMLElement | null} */
let dropEl = null;
let hoverOpen = 0;
/** Where a drop would land among the sidebar's block, an index. @type {number | null} */
let pinAt = null;
/** @type {{box: Element, scroll: number, boxScroll: number, left: number, right: number, boxTop: number, top: number, headBottom: number, end: number, rows: {top: number, bottom: number, height: number, key: string, folder: boolean}[]} | null} */
let geom = null;

const clearDrop = () => {
  dropEl?.classList.remove("is-drop");
  dropEl = null;
  clearTimeout(hoverOpen);
};
/** Files from the computer, not a row of the page. @param {DragEvent} e */
const desk = (e) => !dragging && !!e.dataTransfer?.types.includes("Files");
/** The sidebar's list of places, where the pins and types are. */
const sideList = () => byId("side").querySelector(".list");

/** Read once per drag; again if the sidebar was redrawn or either it (floating, it scrolls itself) or the page scrolled. */
function pinGeom() {
  const box = sideList();
  const head = box?.querySelector(BLOCKS[block]);
  if (!box || !head) return null;
  if (geom?.box === box && geom.scroll === scrollY && geom.boxScroll === box.scrollTop) return geom;
  const items = store.get().tree?.byId;
  const rows = [...box.querySelectorAll(`[data-${block}]`)].map((n) => {
    const key = /** @type {HTMLElement} */ (n).dataset[block] ?? "";
    const { top, bottom, height } = n.getBoundingClientRect();
    return { top, bottom, height, key, folder: block === "pin" && !!items?.get(key)?.isFolder };
  });
  const [b, h] = [box.getBoundingClientRect(), head.getBoundingClientRect()];
  geom = {
    box,
    scroll: scrollY,
    boxScroll: box.scrollTop,
    left: b.left,
    right: b.right,
    boxTop: b.top,
    top: h.top,
    headBottom: h.bottom,
    rows,
    end: (rows.at(-1)?.bottom ?? h.bottom) + PIN_PAD,
  };
  return geom;
}

/** The index a drop would land at, or null: outside the block, or the middle half of a pinned folder (a move; a pin being reordered never moves into one). @param {DragEvent} e */
function pinSpot(e) {
  const g = pinGeom();
  const y = e.clientY;
  if (!g || e.clientX < g.left || e.clientX > g.right || y < g.top || y > g.end) return null;
  for (const [i, r] of g.rows.entries()) {
    const f = (y - r.top) / r.height;
    if (f < 0 || f > 1) continue;
    if (
      r.folder &&
      f > (FOLDER_MIDDLE[0] ?? 0) &&
      f < (FOLDER_MIDDLE[1] ?? 1) &&
      !reordering &&
      !dragging?.includes(r.key)
    )
      return null;
    return f < 0.5 ? i : i + 1;
  }
  return y < (g.rows[0]?.bottom ?? g.headBottom) ? 0 : g.rows.length;
}

/** @param {number} at */
function markPin(at) {
  const g = pinGeom();
  if (!g) return;
  const mark = g.box.querySelector(".fm-pin-mark") ?? g.box.appendChild(el("div", { class: "fm-pin-mark" }));
  const top = (g.rows[at]?.top ?? g.rows.at(-1)?.bottom ?? g.headBottom) - g.boxTop;
  /** @type {HTMLElement} */ (mark).style.setProperty("top", `${top}px`);
  pinAt = at;
}
const clearPin = () => {
  pinAt = null;
  sideList()?.querySelector(".fm-pin-mark")?.remove();
};

/** What a drag showed in the sidebar (Pinned open, an empty Trash) goes with it. */
function endRowDrag() {
  if (!store.get().carrying) return;
  for (const r of byId("list").querySelectorAll(".is-carried")) r.classList.remove("is-carried");
  store.set({ carrying: false });
}

/** A reorder of Types is saved as the whole order; kinds not in the library now keep their places after. @param {string[]} ids @param {number} at */
function typeInto(ids, at) {
  const s = store.get();
  const next = reorder(typesHeld(s), ids, at);
  if (!next) return;
  const rest = [...s.types, ...TYPES].filter((g, i, all) => !next.includes(g) && all.indexOf(g) === i);
  void savePrefs({ types: [...next, ...rest] });
}

/** The pins reordered, or added to; only what was not pinned before is told, and undone: a reorder alone is silent, as in Finder. @param {string[]} ids @param {number} at */
function pinInto(ids, at) {
  const s = store.get();
  const shown = s.pins.filter((p) => liveItem(s, p));
  const next = reorder(
    shown,
    ids.filter((id) => liveItem(s, id)),
    at,
  );
  if (!next) return;
  const before = s.pins;
  void savePrefs({ pins: next });
  const added = next.filter((id) => !shown.includes(id)).length;
  if (added)
    toast({
      title: C.nPinned(added),
      body: "",
      tone: "success",
      icon: MENU_ICONS.pin,
      action: { label: M.cmd.undo, run: () => void savePrefs({ pins: before }) },
    });
}

/**
 * The other selected rows gather into the grabbed one (Finder's icons flying to the pointer): a copy of each tile travels
 * to the grab point, shrinking as it goes, and the rows it left stay faint until the drop, so it reads as one bundle of n.
 * After the drag image is taken, or the copies would be in it.
 * @param {DragEvent} e @param {string[]} ids @param {string} grabbed
 */
function gather(e, ids, grabbed) {
  const [x, y] = [e.clientX, e.clientY];
  requestAnimationFrame(() => {
    for (const id of ids) {
      const row = rowOf(id);
      const pic = row?.querySelector(".fm-pic");
      if (!row || !pic || id === grabbed) continue;
      row.classList.add("is-carried");
      const r = pic.getBoundingClientRect();
      const copy = /** @type {HTMLElement} */ (pic.cloneNode(true));
      copy.classList.add("fm-fly");
      for (const [k, v] of Object.entries({ left: r.left, top: r.top, width: r.width, height: r.height }))
        copy.style.setProperty(k, `${v}px`);
      document.body.append(copy);
      fly(copy, x - r.left - r.width / 2, y - r.top - r.height / 2);
    }
  });
}

/**
 * An item drags as the grabbed row's tile and name, fit to the name (the columns and the second line stay in the list);
 * several, on a stack, a card behind per other item up to two, with their count (Finder). The browser's own image of a
 * row is cut from the page, the card's white in its rounded corners: the row is drawn alone in a clear frame instead,
 * which also holds the card edges (down right) and the count (up left) overhanging it. The image must be in the document
 * when setDragImage reads it and can go as soon as the event returns.
 * @param {DragEvent} e @param {HTMLElement} row @param {number} n
 */
function stackImage(e, row, n) {
  const r = row.getBoundingClientRect();
  const card = /** @type {HTMLElement} */ (row.cloneNode(true));
  card.className = `${row.className} fm-ghost-row`;
  // A row just selected shows its tint on the glide layer, not itself, until it lands: the copy carries its own. And it
  // stands alone: no corner squared to a row selected beside it.
  card.classList.remove("is-arriving", "is-join-up", "is-join-down");
  card.removeAttribute("data-id");
  // never wider than the row: the name truncates only where the list truncates it
  card.style.setProperty("max-width", `${r.width}px`);
  // and the hover's empty tick box over a lone item's tile: a picked set keeps its ticks; nor its place in the list (the
  // indent, the preselected mark)
  for (const x of card.querySelectorAll(`.fm-cols, .fm-act, .fm-line2, .fm-indent, .fm-pre${n > 1 ? "" : ", .fm-box"}`))
    x.remove();
  card.style.setProperty("--depth", "0");
  // Off screen a lazy image never loads: the copy's loads now, from the row's cache.
  for (const m of card.querySelectorAll(".fm-pic img")) /** @type {HTMLImageElement} */ (m).loading = "eager";
  card.dataset.behind = String(Math.min(n - 1, 2));
  if (n > 1) card.append(el("span", { class: "fm-ghost-n" }, [String(n)]));
  const ghost = el("div", { class: "fm-ghost" }, [card]);
  // in the list's own box, so its rules and the columns' container widths lay the copy out as the row
  byId("list").append(ghost);
  // held where it was grabbed, or by its end when the grab was out past the name
  e.dataTransfer?.setDragImage(
    ghost,
    Math.min(e.clientX - r.left, card.offsetWidth - GHOST_PAD) + GHOST_PAD,
    e.clientY - r.top + GHOST_PAD,
  );
  requestAnimationFrame(() => ghost.remove());
}

/** @param {DragEvent} e */
function onDragStart(e) {
  const target = e.target instanceof Element ? e.target : null;
  const pin = /** @type {HTMLElement | null} */ (target?.closest("[data-pin]"))?.dataset.pin;
  const type = /** @type {HTMLElement | null} */ (target?.closest("[data-type]"))?.dataset.type;
  if (!e.dataTransfer) return;
  if (pin || type) {
    [dragging, reordering, block, geom] = [[pin ?? type ?? ""], true, pin ? "pin" : "type", null];
    e.dataTransfer.setData("text/plain", pin ? (store.get().tree?.byId.get(pin)?.name ?? "") : (type ?? ""));
    e.dataTransfer.effectAllowed = "copyMove";
    return;
  }
  const row = /** @type {HTMLElement | null} */ (target?.closest(".fm-row"));
  const id = row?.dataset.id;
  if (!row || !id) return;
  if (!chosen(store.get()).includes(id)) {
    select([id]);
    // The drag image is taken when this returns: the row must already look selected.
    store.flush();
  }
  const s = store.get();
  // Selected, but for a chooser with other rows ticked: the row alone.
  dragging = chosen(s).includes(id) ? chosen(s) : [id];
  geom = null;
  e.dataTransfer.setData("text/plain", dragging.map((i) => s.tree?.byId.get(i)?.name ?? "").join("\n"));
  e.dataTransfer.effectAllowed = "copyMove";
  stackImage(e, row, dragging.length);
  if (dragging.length > 1) gather(e, dragging, id);
  // Drawn after the drag image is taken.
  store.set({ carrying: true });
}

/** The folder under the pointer takes the drop: tinted, and opened in place after HOVER_OPEN_MS if it has rows. @param {HTMLElement | null} t */
function markDrop(t) {
  if (dropEl === t) return;
  clearDrop();
  if (!t) return;
  dropEl = t;
  t.classList.add("is-drop");
  const to = t.dataset.drop ?? "";
  const s = store.get();
  if (t.classList.contains("fm-row") && !s.open.has(to) && s.found === null && s.tree?.kids.get(to)?.length)
    hoverOpen = window.setTimeout(() => perform("toggle-open", to), HOVER_OPEN_MS);
}

/** A drag near the list's top (under its frozen header) or the window's foot scrolls the page, faster the nearer the edge, as Finder's does; dragover alone fires too seldom, so a frame loop runs while the pointer stays in the band. */
let edgeV = 0;
let edgeLoop = 0;
/** @param {DragEvent} e */
function edgeScroll(e) {
  const top = Math.max(0, byId("files").querySelector(".fm-head")?.getBoundingClientRect().bottom ?? 0);
  edgeV = edgeSpeed(e.clientY, top, document.documentElement.clientHeight, EDGE_PX, EDGE_MAX_PX);
  if (edgeV && !edgeLoop) edgeLoop = requestAnimationFrame(edgeStep);
}
function edgeStep() {
  if (!edgeV) {
    edgeLoop = 0;
    return;
  }
  scrollBy(0, edgeV);
  edgeLoop = requestAnimationFrame(edgeStep);
}

/**
 * Laid in the list's card, not over the page: the edge moves with the scroll itself, never a frame behind it. A redraw of
 * the list (a folder opening on hover) drops it; the next dragover lays it again.
 * @param {boolean} on
 */
function deskEdge(on) {
  const card = byId("list").firstElementChild;
  if (!on) return void document.querySelector(".fm-drop")?.remove();
  if (card && !card.querySelector(":scope > .fm-drop"))
    card.append(el("div", { class: "fm-drop", "aria-hidden": "true" }));
}

/**
 * Files from the computer over the page land where a move would: a folder under the pointer (a row, a pin, All Files, an
 * empty folder's Add Files) takes them, ringed as for a move; anywhere else in the list they go to the folder in view,
 * which the list card's dashed edge marks. Nothing greys or covers the rows. Trash takes none. Elsewhere (the top bar,
 * the pane, the margins, the sidebar outside its folders) they are refused, so letting go there cancels; still
 * `preventDefault`, or the browser opens the file itself.
 * @param {DragEvent} e
 */
function deskOver(e) {
  const target = e.target instanceof Element ? e.target : null;
  const kids = /** @type {HTMLElement | null} */ (target?.closest(".fm-kids"))?.dataset.kids;
  // a file's row in an open folder: that folder takes it (Finder), its row ringed
  const t = /** @type {HTMLElement | null} */ (target?.closest("[data-drop]") ?? (kids ? rowOf(kids) : null));
  const into = t?.dataset.drop === TRASH || !t?.closest(DESK_ZONES) ? null : t;
  const here = !t && !!target?.closest(LIST_CARD);
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = into || here ? "copy" : "none";
  markDrop(into);
  deskEdge(here);
}

/** @param {DragEvent} e */
function onDragOver(e) {
  edgeScroll(e);
  if (desk(e)) return deskOver(e);
  // What is on Your Page is never pinned among the private places.
  const pinnable = dragging && !dragging.some((id) => onPage(store.get().tree, id));
  const at = pinnable ? pinSpot(e) : null;
  if (at !== null && e.dataTransfer) {
    e.preventDefault();
    // Within effectAllowed, or the browser never fires the drop.
    e.dataTransfer.dropEffect = "copy";
    clearDrop();
    return markPin(at);
  }
  clearPin();
  if (reordering) return clearDrop();
  const target = e.target instanceof Element ? e.target : null;
  const t = dragging ? /** @type {HTMLElement | null} */ (target?.closest("[data-drop]")) : null;
  const to = t?.dataset.drop ?? "";
  const items = store.get().tree?.byId;
  if (!t || !dragging || (to !== TRASH && items && !dropsOn(items, dragging, to))) return clearDrop();
  e.preventDefault();
  // Between All Files and Your Page a drop is a copy.
  const copies = e.altKey || (to !== TRASH && crosses(store.get().tree, dragging, to === "root" ? null : to));
  if (e.dataTransfer) e.dataTransfer.dropEffect = copies ? "copy" : "move";
  markDrop(t);
}

/** Over for now: nothing is marked, nothing scrolls. */
function leave() {
  edgeV = 0;
  clearDrop();
  clearPin();
  deskEdge(false);
}

function onDragEnd() {
  leave();
  [dragging, geom, reordering, block] = [null, null, false, "pin"];
  endRowDrag();
}

/** @param {DragEvent} e */
function onDrop(e) {
  e.preventDefault();
  const files = e.dataTransfer?.files.length;
  if (!dragging && files) {
    // Files from the computer land in the folder marked under them, else in the one in view; the entries are read inside
    // the event, whose items are gone once it ends.
    const on = dropEl?.dataset.drop;
    const here = e.target instanceof Element && e.target.closest(LIST_CARD);
    const items = [...(e.dataTransfer?.items ?? [])];
    const sources = items.flatMap((i) => i.webkitGetAsEntry?.() ?? i.getAsFile() ?? []);
    const s = store.get();
    leave();
    if (!on && !here) return;
    const to = on ? (on === "root" ? null : on) : s.view === "files" ? placeOf(s) : null;
    return void walk(sources).then((found) => found.length && intake.take(found, to));
  }
  const [ids, to, at, into, copy] = [dragging, dropEl?.dataset.drop, pinAt, block, e.altKey];
  onDragEnd();
  if (ids && at !== null) return into === "type" ? typeInto(ids, at) : pinInto(ids, at);
  const one = ids?.length === 1 ? ids[0] : undefined;
  if (ids && to === TRASH) return perform("trash", one);
  if (!ids || !to) return;
  store.set({ dragged: ids });
  perform(copy ? "copy-to" : "move-to", to);
}

/** Wires the page's drag events, once; returns what a press asks of the drag: a row ready to be dragged. */
export function start() {
  document.addEventListener("dragstart", onDragStart);
  document.addEventListener("dragover", onDragOver);
  document.addEventListener("drop", onDrop);
  document.addEventListener("dragend", onDragEnd);
  // Out of the window (the drag ended off the page, or was dropped nowhere): a leave with nothing it went to.
  document.addEventListener("dragleave", (e) => e.relatedTarget === null && leave());
  return {
    /** A row is dragged by its own press; it is made draggable as the press lands. @param {HTMLElement} row */
    arm(row) {
      row.draggable = true;
    },
  };
}
