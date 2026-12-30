// The list's columns: what each shows, which a view has, and how wide each is. A column is as wide as its longest value
// over every item (or its heading), the same in every folder, so the columns never shift between lists.
/** @import {Item, Tree} from "./tree.js" */
import { F } from "../core/copy-library.js";
import { sizeLabel } from "../shared/units.js";
import { isLink, usedAt } from "./tree.js";
import { whenOf } from "./when.js";

/** @type {Record<string, {label: string, value: (item: Item, now: number) => string}>} */
export const COLS = {
  mod: { label: F.col.mod, value: (i, now) => whenOf(i.mod, now) },
  used: { label: F.col.used, value: (i, now) => whenOf(usedAt(i), now) },
  created: { label: F.col.created, value: (i, now) => (i.created ? whenOf(i.created, now) : F.none) },
  presented: { label: F.col.presented, value: (i, now) => (i.isFolder || isLink(i) ? F.none : whenOf(i.shownAt, now)) },
  size: { label: F.col.size, value: (i) => (i.bytes ? sizeLabel(i.bytes) : F.none) },
  kind: { label: F.col.kind, value: (i) => i.label },
  slides: { label: F.col.slides, value: (i) => (i.pages ? String(i.pages) : F.none) },
  days: { label: F.col.days, value: (i) => F.days(i.days) },
};

/**
 * The columns a view shows, in order: Trash's are fixed; Recents lists by Last Used, which stands in for Modified in its
 * place (moving, hiding or swapping it is done to Modified).
 * @param {string} view @param {string[]} saved
 */
export const colsOf = (view, saved) =>
  view === "trash" ? ["size", "days"] : view === "recents" ? saved.map((c) => (c === "mod" ? "used" : c)) : saved;

// Parameters that grant access (Zoom pwd, SharePoint and OneDrive e, Drive resourcekey, tokens, signatures): kept in
// the stored link, never shown, since the library can be on a projector.
const SECRET = /^(pwd|passcode|password|e|resourcekey|token|key|sig|signature|code)$/i;

/**
 * A stored link as a row shows it: no scheme, no fragment, no trailing slash on the path, secrets out of the
 * query; the query stays since it can name the page.
 * @param {string} link a stored link
 */
export function linkAddress(link) {
  const u = new URL(link);
  let path = u.pathname.replace(/\/$/, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // a path that is not valid UTF-8 shows as stored
  }
  for (const name of [...u.searchParams.keys()]) if (SECRET.test(name)) u.searchParams.delete(name);
  return `${u.hostname}${path}${u.search}`;
}

/**
 * The phone's line under the name, where the columns go: the kind, then the user's columns in order (Kind once), the
 * empty ones left out ("Word document · Nov 27, 2026 · 46 KB"); Trash's fixed Kind · Days Left.
 * @param {Item} item @param {string} view @param {string[]} cols @param {number} now
 */
export function lineTwo(item, view, cols, now) {
  if (item.isFolder) return item.bytes ? sizeLabel(item.bytes) : F.none;
  if (isLink(item)) return item.url ? linkAddress(item.url) : F.none;
  if (view === "trash") return `${item.label} · ${COLS.days?.value(item, now)}`;
  const values = cols.filter((c) => c !== "kind").map((c) => COLS[c]?.value(item, now) ?? F.none);
  return [item.label, ...values.filter((v) => v !== F.none)].join(" · ");
}

const px = (/** @type {CSSStyleDeclaration} */ style, /** @type {string} */ name) =>
  Number.parseFloat(style.getPropertyValue(name));

/** A canvas font from a computed style, the weight swapped when given. @param {CSSStyleDeclaration} cs @param {string} [weight] */
const fontOf = (cs, weight = cs.fontWeight) => `${cs.fontStyle} ${weight} ${cs.fontSize} ${cs.fontFamily}`;

/**
 * Sets each shown column's width on `files` (`--w-<column>`), from the fonts the header draws it in. Needs the header in
 * the page.
 * @param {HTMLElement} files @param {Tree} tree @param {string[]} cols @param {number} now
 */
export function measureColumns(files, tree, cols, now) {
  const cell = files.querySelector(".fm-head .fm-c .fm-hl");
  const value = files.querySelector(".fm-head .fm-c");
  if (!cell || !value) return;
  const pen = document.createElement("canvas").getContext("2d");
  if (!pen) return;
  const [label, plain, own] = [getComputedStyle(cell), getComputedStyle(value), getComputedStyle(files)];
  const [room, slack] = [px(own, "--sort-room"), px(own, "--fit-slack")];
  const items = [...tree.all, ...tree.trash];
  for (const c of cols) {
    pen.font = fontOf(plain, "normal");
    const values = Math.max(0, ...items.map((i) => pen.measureText(COLS[c]?.value(i, now) ?? "").width));
    pen.font = fontOf(label);
    const heading = pen.measureText(COLS[c]?.label ?? "").width + room;
    files.style.setProperty(`--w-${c}`, `${Math.ceil(Math.max(values, heading)) + slack}px`);
  }
}

/**
 * Shares out the room the columns do not need, up to `--spread-max` each, so a wide list reads spread; but never the room
 * the longest name on screen needs, or the least width a name holds (kept `--name-gap` clear of the columns). Run after the rows are drawn and whenever
 * the list's own width changes.
 * @param {HTMLElement} files
 */
export function spreadColumns(files) {
  files.style.setProperty("--spread", "0px");
  for (const c of files.querySelectorAll(".is-fit-off")) c.classList.remove("is-fit-off");
  const rows = [...files.querySelectorAll(".fm-row")];
  const shown = [...(rows[0]?.querySelectorAll(".fm-cols > .fm-c") ?? [])].filter(
    (c) => /** @type {HTMLElement} */ (c).offsetWidth,
  );
  if (shown.length === 0) return;
  // The name holds `--name-min` in the header and the rows; the last columns go while that overflows a line: the header,
  // and the deepest row, whose indent leaves its name the least. Offsets, not rects or scrollWidth: both count a dragged
  // or gliding column's translate. Each line is its cells' offsetParent.
  const depth = (/** @type {Element} */ r) => Number(/** @type {HTMLElement} */ (r).style.getPropertyValue("--depth"));
  const deepest = rows.reduce((a, r) => (depth(r) > depth(a) ? r : a));
  const lines = [files.querySelector(".fm-head"), deepest].filter((l) => l instanceof HTMLElement);
  const over = (/** @type {HTMLElement} */ l) => {
    const end = l.clientWidth - Number.parseFloat(getComputedStyle(l).paddingRight);
    return [...l.querySelectorAll(":scope > *, :scope > .fm-cols > *")].some(
      (k) => k instanceof HTMLElement && k.offsetWidth && k.offsetLeft + k.offsetWidth > end + 0.5,
    );
  };
  while (shown.length > 1 && lines.some(over)) {
    const off = /** @type {HTMLElement} */ (shown.pop()).dataset.c;
    for (const c of files.querySelectorAll(`.fm-c[data-c="${off}"]`)) c.classList.add("is-fit-off");
  }
  const own = getComputedStyle(files);
  const need = Math.max(
    ...rows.map((r) => {
      const name = /** @type {HTMLElement} */ (r.querySelector(".fm-name"));
      const least = Number.parseFloat(getComputedStyle(/** @type {Element} */ (name.parentElement)).minWidth) || 0;
      const words = [...name.children].reduce((n, k) => n + k.scrollWidth, 0);
      return name.getBoundingClientRect().left + Math.max(least, words);
    }),
  );
  const free = (shown[0]?.getBoundingClientRect().left ?? 0) - px(own, "--name-gap") - need;
  files.style.setProperty("--spread", `${Math.max(0, Math.min(px(own, "--spread-max"), free / shown.length))}px`);
}
