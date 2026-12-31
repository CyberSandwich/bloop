// What moves in the list and the sidebar's places once the chrome is in: the tint under the pointer, the selection's tint
// travelling from the row that had it to the one that takes it, and the rows of a changed search. First paint draws
// none of it (list.js `move`).
/** @import {createStore, State} from "./state.js" */
import { fade, fold, glide, hover, rehover, timing, tint, tintAt } from "../core/motion.js";
import { still } from "../core/still.js";
import { byId } from "../core/ui.js";
import { inView } from "./drawn.js";
import { move } from "./list.js";

/** The list's card and the rows selected in it. @returns {{card: HTMLElement | null, rows: HTMLElement[]}} */
const selected = () => {
  const card = /** @type {HTMLElement | null} */ (byId("list").querySelector(":scope > .list"));
  return { card, rows: /** @type {HTMLElement[]} */ ([...(card?.querySelectorAll(".fm-row.is-sel") ?? [])]) };
};

/** One selected row to another (arrows, a click, into or out of an open folder): its tint and ⋯ travel there. @param {() => void} draw */
function pick(draw) {
  const before = selected();
  const was = before.rows.length === 1 ? tintAt(before.card, before.rows[0]) : null;
  draw();
  const after = selected();
  const [a, b] = [before.rows.map((r) => r.dataset.id), after.rows.map((r) => r.dataset.id)];
  if (!after.card || a.join() === b.join()) return;
  tint(a.length === 1 && b.length === 1 ? (after.rows[0] ?? null) : null, was, after.card, ".fm-more");
}

/** What the rows were last drawn for: a changed query or sort within one place moves the rows, a folder opened or closed folds its rows, another place or the first read fades them in. @param {State} s */
const seen = (s) => ({
  q: s.q,
  place: `${s.view}|${s.folder ?? s.space}|${s.group}`,
  sort: s.sort,
  trashSort: s.trashSort,
  open: s.open,
  loading: s.loading || !s.tree,
});
let drawn = /** @type {ReturnType<typeof seen> | null} */ (null);
/** The folders whose rows are on the move, and which way: a click on one turns it back at once. @type {Map<string, {run: ReturnType<typeof fold>, open: boolean, over: boolean}>} */
const folds = new Map();
/** The redraw that waits while rows fold shut, since they stand until then; it draws what the store holds by then. @type {(() => void) | null} */
let owed = null;
/** A button is down: a redraw now would replace the row under it, and the click would be lost. */
let pressed = false;

/** Pictures of rows folding open that are not in yet, with their addresses. @type {Map<Element, string>} */
const held = new Map();
/** Takes their addresses: they are fetched and decoded once the rows stand, never during a fold. @param {HTMLElement} group */
function holdPictures(group) {
  for (const img of group.querySelectorAll("img.thumb.loading[src]")) {
    held.set(img, img.getAttribute("src") ?? "");
    img.removeAttribute("src");
  }
}
/** Gives the addresses back once no folder is on the move. */
function loadPictures() {
  if ([...folds.values()].some((f) => !f.over)) return;
  for (const [img, src] of held) img.setAttribute("src", src);
  held.clear();
}

/** Lets go of every fold, once the rows are drawn as they should stand. */
function drop() {
  for (const f of folds.values()) f.run.cancel();
  folds.clear();
  owed = null;
  loadPictures();
}

/** Draws what waits, once nothing folds shut any more. */
function settle() {
  const all = [...folds.values()];
  if (pressed || !all.length || all.some((f) => !f.over)) return;
  owed?.();
  drop();
}

/** Starts a folder's fold, or turns the one under way back. @param {string} id @param {ReturnType<typeof fold>} [run] @param {boolean} [open] */
function send(id, run, open = false) {
  const was = folds.get(id);
  const f = was ? { ...was, open: !was.open, over: false } : run && { run, open, over: false };
  if (!f) return;
  folds.set(id, f);
  void (was ? f.run.turn() : f.run.done).then(() => {
    if (folds.get(id) !== f) return;
    f.over = true;
    loadPictures();
    settle();
  });
}

const kidsOf = (/** @type {HTMLElement} */ card, /** @type {string} */ id) =>
  /** @type {HTMLElement | null} */ (card.querySelector(`.fm-kids[data-kids="${CSS.escape(id)}"]`));
/** A folder row's arrow: the badge on its picture, or while picking the one at its end. */
const chevOf = (/** @type {HTMLElement} */ card, /** @type {string} */ id) => {
  const row = card.querySelector(`.fm-row[data-id="${CSS.escape(id)}"]`);
  const both = row?.querySelectorAll(":is(.fm-mark, .fm-fold) > .icon") ?? [];
  return [...both].find((icon) => icon.getClientRects().length > 0) ?? null;
};

/** Folds folder `id` open, `at` the time its fold had reached before the redraw. @param {HTMLElement} card @param {string} id @param {CSSNumberish | null} [at] */
function unfold(card, id, at = null) {
  const group = kidsOf(card, id);
  if (!group) return;
  const chevron = chevOf(card, id);
  const run = fold([group], true, chevron);
  if (at !== null) for (const a of [group, chevron].flatMap((el) => el?.getAnimations() ?? [])) a.currentTime = at;
  holdPictures(group);
  send(id, run, true);
}

/**
 * A redraw that changes what is in front moves the rows instead of swapping them. A folder closing folds its rows shut
 * before the redraw, one opening unfolds after it, and a click on one still moving turns it back; another place, or the first read, fades the rows in. A changed search or
 * sort, in the same view: a row in both lists glides from where it was (mid-glide included, so fast typing carries on from
 * there), a row that left fades out where it stood, a new one fades in, and the card eases to its new height.
 * @param {State} s @param {() => void} paint
 */
function rows(s, paint) {
  // The rows are made anew: whatever still moved is let go of.
  const draw = () => {
    paint();
    drop();
  };
  const prev = drawn ?? seen(s);
  drawn = seen(s);
  const { place } = drawn;
  const card = /** @type {HTMLElement | null} */ (byId("list").querySelector(":scope > .list"));
  if (!card || s.loading || !s.tree || still()) return draw();
  if (place !== prev.place || prev.loading) {
    draw();
    const body = card.querySelector(":scope > [role=tree]");
    return body instanceof HTMLElement ? fade(body, false, timing("--dur-enter", "--ease-out")) : undefined;
  }
  const [shut, opened] = [
    [...prev.open].filter((id) => !s.open.has(id)),
    [...s.open].filter((id) => !prev.open.has(id)),
  ];
  const go = s.q !== prev.q || s.sort !== prev.sort || s.trashSort !== prev.trashSort;
  if (!go) {
    // The rows of every folder on the move are drawn, so one clicked again turns back, and one more may fold shut beside it.
    const groups = shut.flatMap((id) => (folds.has(id) ? [] : (kidsOf(card, id) ?? [])));
    if (opened.every((id) => folds.has(id)) && (groups.length || [...shut, ...opened].some((id) => folds.has(id)))) {
      owed = paint;
      for (const id of [...shut, ...opened]) send(id);
      for (const g of groups) {
        const id = g.dataset.kids ?? "";
        send(id, fold([g], false, chevOf(card, id)), false);
      }
      return;
    }
    // A redraw for something else waits for the rows folding shut.
    if (!opened.length && [...folds.values()].some((f) => !f.open)) {
      owed = paint;
      return;
    }
    // A folder still opening goes on from where it was, on the rows made anew.
    const going = [...folds].flatMap(([id, f]) =>
      f.open && !f.over ? [{ id, at: kidsOf(card, id)?.getAnimations()[0]?.currentTime ?? null }] : [],
    );
    draw();
    for (const { id, at } of going) unfold(card, id, at);
    for (const id of opened) unfold(card, id);
    return;
  }
  const was = new Map(
    [...card.querySelectorAll(".fm-row:not(.is-leaving)")].map((r) => [
      /** @type {HTMLElement} */ (r).dataset.id,
      { el: /** @type {HTMLElement} */ (r), at: r.getBoundingClientRect() },
    ]),
  );
  const fromH = card.getBoundingClientRect().height;
  draw();
  const [opts, b] = [timing(), card.getBoundingClientRect()];
  // The card clips what fades past its edge while it eases to its new height.
  if (Math.abs(fromH - b.height) >= 1) {
    card.style.setProperty("overflow", "clip");
    card.animate({ height: [`${fromH}px`, `${b.height}px`] }, opts).finished.then(
      () => card.style.removeProperty("overflow"),
      () => {},
    );
  }
  // Every place is read before the first row moves: a read after a move lays the whole list out again.
  const now = [...card.querySelectorAll(".fm-row")].map(
    (r) => /** @type {const} */ ([/** @type {HTMLElement} */ (r), r.getBoundingClientRect()]),
  );
  for (const [r, at] of now) {
    const old = was.get(r.dataset.id);
    was.delete(r.dataset.id);
    if (!inView(at) && !(old && inView(old.at))) continue;
    if (old) glide(r, old.at, at, false, opts);
    else fade(r, false, opts);
  }
  card.classList.add("fm-glide-box");
  // A leaver is a copy: the row itself is kept by list.js, and is the same node again when the search is cleared.
  for (const { el, at } of was.values()) {
    if (!inView(at)) continue;
    const gone = /** @type {HTMLElement} */ (el.cloneNode(true));
    gone.classList.add("is-leaving");
    gone.setAttribute("aria-hidden", "true");
    const put = {
      top: `${at.top - b.top - card.clientTop}px`,
      left: `${at.left - b.left - card.clientLeft}px`,
      width: `${at.width}px`,
    };
    for (const [k, v] of Object.entries(put)) gone.style.setProperty(k, v);
    card.append(gone);
    fade(gone, true, opts);
  }
}

/** @param {ReturnType<typeof createStore>} state */
export function mountListMotion(state) {
  document.addEventListener("pointerover", hover);
  document.addEventListener("pointerdown", () => {
    pressed = true;
  });
  // After the click that a release brings.
  for (const type of ["pointerup", "pointercancel"])
    document.addEventListener(type, () =>
      setTimeout(() => {
        pressed = false;
        settle();
      }),
    );
  move.pick = pick;
  move.rows = rows;
  drawn = seen(state.get());
  // A redraw under a still pointer leaves the tint on the row there.
  state.on(
    ["tree", "view", "folder", "space", "group", "found", "sort", "trashSort", "cols", "open", "pins", "types", "shut"],
    rehover,
  );
}
