// What moves in the list and the sidebar's places once the chrome is in: the tint under the pointer, the selection's tint
// travelling from the row that had it to the one that takes it, and the rows of a changed search. First paint draws
// none of it (list.js `move`).
/** @import {createStore, State} from "./state.js" */
import { fade, fold, glide, hover, rehover, timing, tint, tintAt } from "../core/motion.js";
import { still } from "../core/still.js";
import { byId } from "../core/ui.js";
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
  place: `${s.view}|${s.folder}|${s.group}`,
  sort: s.sort,
  trashSort: s.trashSort,
  open: s.open,
  loading: s.loading || !s.tree,
});
let drawn = /** @type {ReturnType<typeof seen> | null} */ (null);
/** A folder's rows are folding shut: the redraw waits for them, and draws what the store holds by then. */
let closing = false;

const kidsOf = (/** @type {HTMLElement} */ card, /** @type {string} */ id) =>
  /** @type {HTMLElement | null} */ (card.querySelector(`.fm-kids[data-kids="${CSS.escape(id)}"]`));
/** A folder row's arrow: at the row's end in a chooser, else the badge on its picture. */
const chevOf = (/** @type {HTMLElement} */ card, /** @type {string} */ id) => {
  const row = card.querySelector(`.fm-row[data-id="${CSS.escape(id)}"]`);
  return row?.querySelector(".fm-act > .icon") ?? row?.querySelector(".fm-mark > .icon") ?? null;
};

/**
 * A redraw that changes what is in front moves the rows instead of swapping them. A folder closing folds its rows shut
 * before the redraw, one opening unfolds after it; another place, or the first read, fades the rows in. A changed search or
 * sort, in the same view: a row in both lists glides from where it was (mid-glide included, so fast typing carries on from
 * there), a row that left fades out where it stood, a new one fades in, and the card eases to its new height.
 * @param {State} s @param {() => void} draw
 */
function rows(s, draw) {
  if (closing) return;
  const place = `${s.view}|${s.folder}|${s.group}`;
  const prev = drawn ?? seen(s);
  drawn = seen(s);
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
  if (s.q === prev.q && s.sort === prev.sort && s.trashSort === prev.trashSort && (shut.length || opened.length)) {
    const groups = shut.flatMap((id) => kidsOf(card, id) ?? []);
    if (groups.length) {
      closing = true;
      const run = fold(groups, false, chevOf(card, shut[0] ?? ""));
      return void run.done.then(() => {
        closing = false;
        draw();
        run.cancel();
      });
    }
    draw();
    const [first] = opened.flatMap((id) => kidsOf(card, id) ?? []);
    return first && void fold([first], true, chevOf(card, opened[0] ?? ""));
  }
  const go = s.q !== prev.q || s.sort !== prev.sort || s.trashSort !== prev.trashSort;
  if (!go) return draw();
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
  for (const r of card.querySelectorAll(".fm-row")) {
    const old = was.get(/** @type {HTMLElement} */ (r).dataset.id);
    was.delete(/** @type {HTMLElement} */ (r).dataset.id);
    if (old) glide(/** @type {HTMLElement} */ (r), old.at, r.getBoundingClientRect(), false, opts);
    else fade(/** @type {HTMLElement} */ (r), false, opts);
  }
  card.classList.add("fm-glide-box");
  // A leaver is a copy: the row itself is kept by list.js, and is the same node again when the search is cleared.
  for (const { el, at } of was.values()) {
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
  move.pick = pick;
  move.rows = rows;
  drawn = seen(state.get());
  // A redraw under a still pointer leaves the tint on the row there.
  state.on(
    ["tree", "view", "folder", "group", "found", "sort", "trashSort", "cols", "open", "pins", "types", "shut"],
    rehover,
  );
}
