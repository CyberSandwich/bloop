// /library's drawing: the rows, the folders, and the page around them from a list. `paint` reads only its arguments
// and the state; `render` repaints and keeps focus on the control it redrew.
/** @import {Folder, List, Row} from "./model.js" */
import { itemsWord, quotaLine, quotaShare, T } from "../core/copy-library.js";
import { ICONS } from "../core/icons.js";
import { loader } from "../core/loader.js";
import { tile as glyphTile, moreButton, rowBody, thumb, tickBox } from "../core/rows.js";
import { el, focusTitle, icon, lostFocus, setText, show } from "../core/ui.js";
import { GLYPHS } from "./glyphs.js";
import { need } from "./lazy.js";
import * as M from "./model.js";
import { els, hooks, state } from "./state.js";

export const paintHooks = {
  /** All Files' rows as painted: library/intake.js puts the files being added there before the server lists them. */
  rowsOf: /** @type {(rows: Row[]) => Row[]} */ ((rows) => rows),
  /** Select mode's hook (library/select.js): runs after every list paint, to draw its checkboxes. */
  after: /** @type {(() => void) | null} */ (null),
  /** The filter's empty result (library/folders.js, which owns the filter). */
  none: /** @type {(() => Node) | null} */ (null),
};

/** The root's empty tile as the page ships it: a folder says its own, and the root's comes back. @type {string[]} */
let rootEmpty = [];
/** @type {ResizeObserver | null} */
let crumbRoom = null;
/** @type {IntersectionObserver | null} */
let pager = null;

export function initView() {
  rootEmpty = [els.emptyTitle.textContent ?? "", els.emptyLine.textContent ?? ""];
  // The bottom panel's height, so a toast sits just above it however its buttons stack (library.css --toast-lift).
  new ResizeObserver(() => document.body.style.setProperty("--panel", `${els.panel.offsetHeight}px`)).observe(
    els.panel,
  );
  // The crumbs take the room the title leaves (library.css .lib-crumbs): their overflow is what does not fit. Shown, the
  // Path button is gone and its room is theirs; hidden, the button holds room they would need to borrow back.
  crumbRoom = new ResizeObserver(() => {
    const row = /** @type {HTMLElement} */ (els.crumbs.parentElement);
    const shown = row.classList.contains("has-crumbs");
    const borrowed = shown || els.pathButton.hidden ? 0 : els.pathButton.offsetWidth + 8;
    row.classList.toggle(
      "has-crumbs",
      els.crumbs.childElementCount > 0 && els.crumbs.scrollWidth - els.crumbs.clientWidth <= borrowed,
    );
  });
  crumbRoom.observe(els.crumbs);
}

/** A format glyph by the name of its icon in core/icons.js or library/glyphs.js. */
const ICON_NAME = {
  deck: "presentation",
  document: "file-text",
  sheet: "file-spreadsheet",
  image: "image",
  video: "film",
};

/** A glyph's drawing, the library's set before the shared one. @param {string} name */
export const partsOf = (name) =>
  GLYPHS[/** @type {keyof typeof GLYPHS} */ (name)] ??
  ICONS[/** @type {keyof typeof ICONS} */ (name)] ??
  ICONS["file-text"];

export const glyph = (/** @type {string} */ name) => icon(partsOf(name));

/** The control a repaint drew for `key`, standing in for the one it replaced. @param {string | null | undefined} key */
export const byKey = (key) =>
  key ? /** @type {HTMLElement | null} */ (document.querySelector(`[data-key="${CSS.escape(key)}"]`)) : null;

/** Says `text` in the page's polite region; the same words again are said again (a new text node, not setText). */
export const polite = (/** @type {string} */ text) => {
  els.polite.textContent = text;
};

/** The tick's room on a row that has none (a folder, a file not ready), so the columns line up. */
const noTick = () => el("span", { class: "tick-box" });

/** The 40 px tile: slide 1 once prepared, the kind glyph before, the loader over it while uploading. @param {Row} row */
export function tile(row) {
  if (row.upload !== undefined)
    return el("span", { class: "thumb lib-loading" }, [loader(row.name, row.thumb ?? null)]);
  const src = state.list?.switches.previews === "on" ? (row.thumb ?? null) : null;
  return thumb(partsOf(ICON_NAME[M.glyphOf(row)]), src, M.pagedTile(row.ext));
}

/**
 * Line 2: kind · size · folder · date, then the chip and its reason, or the fonts note. The folder comes before the date
 * so a narrow card clips the date, not the name that tells two same-named files apart.
 * @param {Row} row @param {string[]} words kind, size, date @param {string} [folder] Up Next only
 */
function line(row, words, folder) {
  const s = M.status(row);
  const parts = [];
  const rest = [];
  if (words.length) {
    const [kind, size, date] = words;
    parts.push(el("span", { class: "lib-kind" }, [kind ?? ""]), el("span", { class: "lib-size" }, [size ?? ""]));
    if (folder) rest.push(el("span", { class: "lib-folder" }, [folder]));
    if (date) rest.push(el("span", { class: "lib-date" }, [date]));
  }
  if (s.chip) rest.push(el("span", { class: `chip ${s.tone}` }, [s.chip]));
  if (s.reason) rest.push(el("span", { class: "lib-reason" }, [s.reason]));
  if (rest.length) parts.push(el("span", { class: "lib-rest" }, rest));
  // The note is a glyph beside the truncating text, never inside it; the words are its accessible name.
  const flag = s.fonts
    ? [el("span", { class: "lib-flag" }, [glyph("triangle-alert"), el("span", { class: "lib-flag-words" }, [s.fonts])])]
    : [];
  return el("span", { class: "small lib-line" }, [el("span", { class: "lib-text" }, parts), ...flag]);
}

/**
 * One row: the row button (preview), then the tick and More beside it, never nested (design-surfaces.md "Library"). Names
 * reach the DOM as text only.
 * @param {Row} row @param {"up" | "all"} where @param {number} [n] the Up Next number
 */
function rowItem(row, where, n) {
  const key = `${where}:${row.id}`;
  const words = M.rowLine(row, Date.now()).split(" · ").filter(Boolean);
  const folder = where === "up" ? row.folder : undefined;
  // The side card hides line 2 (library.css), so the folder keeps a line of its own there: it is what tells two files
  // of one name apart. Elsewhere line 2 carries it and this one is hidden.
  const second = new DocumentFragment();
  second.append(line(row, words, folder), ...(folder ? [el("span", { class: "small lib-where" }, [folder])] : []));
  const open = el("button", { class: "row lib-open", type: "button", "data-key": `${key}:open` }, [
    ...(n ? [el("span", { class: "lib-n", "aria-hidden": "true" }, [String(n)])] : []),
    // All Files lists kind and size as columns on a desk (app.css .row-cols); Up Next's 280 card has no room.
    ...rowBody(tile(row), M.nameParts(row.name), second, where === "all" ? words.slice(0, 2) : []),
  ]);
  const tickSlot = M.canTick(row)
    ? tickBox(`${T.upNextFor}${row.name}`, row.selected, { "data-key": `${key}:tick` })
    : noTick();
  const parts = [open, tickSlot, moreButton(`${T.moreFor}${row.name}`, { "data-key": `${key}:more` })];
  if (where === "up") parts.unshift(el("span", { class: "lib-grip", "aria-hidden": "true" }, [glyph("grip-vertical")]));
  const item = el(
    "li",
    {
      class: `lib-item${row.upload !== undefined ? " is-upload" : ""}`,
      "data-id": row.id,
    },
    parts,
  );
  if (row.upload !== undefined) item.setAttribute("data-upload", row.upload);
  return item;
}

/**
 * A folder row: it opens in place (a tap goes in), More beside it holds Rename, Move and Trash. No tick: Up Next is files.
 * @param {Folder} f
 */
function folderItem(f) {
  const key = `folder:${f.id}`;
  const open = el("button", { class: "row lib-open", type: "button", "data-key": `${key}:open` }, [
    ...rowBody(
      glyphTile(partsOf("folder")),
      [f.name, ""],
      el("span", { class: "small lib-line" }, [el("span", { class: "lib-text" }, [itemsWord(f.items)])]),
    ),
  ]);
  return el("li", { class: "lib-item", "data-id": f.id, "data-folder": "" }, [
    open,
    noTick(),
    moreButton(`${T.moreFor}${f.name}`, { "data-key": `${key}:more` }),
  ]);
}

/** The same control on the file's row in the other list: an unticked Up Next row leaves, its All Files row stays. @param {string} key */
const twin = (key) =>
  key.startsWith("up:") ? `all:${key.slice(3)}` : key.startsWith("all:") ? `up:${key.slice(4)}` : null;

/**
 * Focus survives a repaint: the control with the same key gets it back, else the same control on the file's other row,
 * else the title, so a repaint never drops focus to the page.
 */
function keep(/** @type {() => void} */ paintFn) {
  const key = document.activeElement?.getAttribute("data-key");
  paintFn();
  if (!key) return;
  const next = byKey(key) ?? byKey(twin(key));
  if (next) next.focus({ preventScroll: true });
  else if (lostFocus()) focusTitle(els.title);
}

export function render() {
  keep(() => paint(state.list, state.view));
  hooks.watch();
}

/** @param {List} next */
export function setList(next) {
  state.list = next;
  render();
}

/** @param {string} text */
export function setFilter(text) {
  state.filter = text;
  render();
}

/**
 * The page for a list (null while it loads) in a view: what it reads is its arguments, and the DOM is all it touches.
 * @param {List | null} shown @param {string} at
 */
function paint(shown, at) {
  const loading = !shown;
  els.body.classList.toggle("is-loading", loading);
  if (!shown) return;
  // Open uploads need intake to say which are paused and to offer Choose File.
  if (shown.uploads.length) void need("intake");
  const everything = paintHooks.rowsOf(M.allRows(shown));
  const upRows = M.upNextRows(shown);
  const folder = shown.folder ?? null;
  const filterText = state.filter;
  const name = (/** @type {{name: string}} */ n) => n.name.toLowerCase().includes(filterText);
  const rows = filterText ? everything.filter(name) : everything;
  const folders = (filterText ? shown.folders?.filter(name) : shown.folders) ?? [];
  // The library is empty only at the root with nothing in it; an empty folder keeps its place, and Up Next with it.
  const bare = everything.length + (shown.folders?.length ?? 0) === 0;
  const empty = bare && !folder;
  els.body.classList.toggle("is-empty", empty);
  show(els.admin, shown.account.admin === true);
  if (at === "files") {
    setText(els.title, folder?.name ?? T.title);
    show(els.back, !!folder);
    show(els.pathButton, !!folder);
    // On a desk the way up is the crumbs, each a drop target for what is dragged (library/select.js).
    els.crumbs.replaceChildren(
      ...(folder
        ? [
            el(
              "ol",
              {},
              [{ id: "", name: T.title }, ...(shown.path ?? [])].map((step, i, all) =>
                el("li", {}, [
                  el(
                    "button",
                    {
                      class: "btn text",
                      type: "button",
                      "data-drop": step.id,
                      ...(i === all.length - 1 ? { "aria-current": "page" } : {}),
                    },
                    [step.name],
                  ),
                ]),
              ),
            ),
          ]
        : []),
    );
    // Observing again reports at once: the new crumbs are measured before the next paint.
    crumbRoom?.unobserve(els.crumbs);
    crumbRoom?.observe(els.crumbs);
  }
  setText(els.emptyTitle, folder ? T.emptyFolder : (rootEmpty[0] ?? ""));
  setText(els.emptyLine, folder ? T.emptyFolderLine : (rootEmpty[1] ?? ""));
  els.body.classList.toggle("has-up", upRows.length > 0);

  const share = quotaShare(shown.quota);
  // The trash view writes its own line there ("Trash uses 240 MB of your 5 GB.").
  if (at === "files") setText(els.quota, quotaLine(shown.quota));
  els.body.classList.toggle("is-near", share >= 0.9);
  els.bar.setAttribute("aria-valuenow", String(Math.min(100, Math.round(share * 100))));
  const limit = Math.max(1, shown.quota.limit);
  els.used.style.setProperty("--w", String(Math.min(1, shown.quota.used / limit)));
  els.reserved.style.setProperty("--w", String(Math.min(1, share)));

  show(els.empty, bare);
  show(els.sample, empty);
  // One primary per view: Add Files only in the empty library; an empty folder keeps Present as its primary.
  els.add.className = `btn ${empty ? "primary" : "secondary"}`;
  show(els.present, !empty);
  els.present.disabled = false;
  els.presentCard.disabled = false;

  // A live drag owns Up Next's rows until the drop, which paints the order it leaves (reorder.js).
  if (!els.upList.querySelector(".is-dragging"))
    els.upList.replaceChildren(...upRows.map((r, i) => rowItem(r, "up", i + 1)));
  show(els.clear, upRows.length > 0);
  const first = upRows[0];
  els.first.replaceChildren(...(first ? [T.opensFirst, el("strong", {}, [first.name])] : []));
  const none = filterText && folders.length + rows.length === 0 ? paintHooks.none?.() : null;
  els.fileList.replaceChildren(
    ...(none ? [none] : [...folders.map(folderItem), ...rows.map((r) => rowItem(r, "all"))]),
  );
  paintHooks.after?.();

  const trash = shown.trash.count;
  show(els.trashLink, trash > 0);
  els.trashLink.replaceChildren(el("span", { class: "lib-num" }, [`${T.trashTitle} · ${trash}`]));

  pager?.disconnect();
  const last = els.fileList.lastElementChild;
  if (shown.next && last && "IntersectionObserver" in globalThis) {
    pager = new IntersectionObserver(
      (seen) => seen.some((e) => e.isIntersecting) && void need("more").then((m) => m?.next()),
    );
    pager.observe(last);
  }
}
