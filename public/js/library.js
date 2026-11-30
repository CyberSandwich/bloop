// /library: the list, Up Next, quota and the panel paint from the last answer kept in
// sessionStorage, then the fetch replaces it in place. Every write is optimistic and reverts in the frame its refusal
// arrives. The rest loads by intent: each lazy module exports `start(page)` and gets the page object below.
/** @import {List, Row} from "./library/model.js" */
import {
  deletingLine,
  fullLine,
  isPaged,
  itemsWord,
  positionText,
  quotaLine,
  quotaShare,
  T,
} from "./core/copy-library.js";
import { ICONS } from "./core/icons.js";
import { loader } from "./core/loader.js";
import { rowBody } from "./core/rows.js";
import { sessionStore } from "./core/store.js";
import { createToaster } from "./core/toast.js";
import { byId, el, focusTitle, icon, lostFocus, setText, show } from "./core/ui.js";
import { GLYPHS } from "./library/glyphs.js";
import * as M from "./library/model.js";
import { createNet } from "./library/net.js";
import { MIB } from "./shared/units.js";

const CACHE = "bloop.library";
const CACHE_TAG = "bloop.library.etag";
const SORT_KEY = "bloop.library.sort";
const UNDO_MS = 8000;
/** "Up Next Cleared" has no trash behind it, so its Undo waits longer (plan 7.3). */
const CLEARED_MS = 30_000;
const POLL_MS = 10_000;
const SLOW_MS = 4000;

const net = createNet({ timeoutMs: 15_000 });
const store = sessionStore();
const prefs = (() => {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
})();

// transitional: A: /account is the accounts change's page; until it exists library.html's bar has no Account link
// (library.md section 1), since every preview page's links must resolve (site-open.test.ts).
const els = {
  body: document.body,
  title: byId("title"),
  quota: byId("quota"),
  bar: byId("bar"),
  used: byId("bar-used"),
  reserved: byId("bar-reserved"),
  note: byId("note"),
  card: byId("card"),
  cardTitle: byId("card-title"),
  cardLine: byId("card-line"),
  cardAction: /** @type {HTMLButtonElement} */ (byId("card-action")),
  empty: byId("empty"),
  emptyTitle: byId("empty-title"),
  emptyLine: byId("empty-line"),
  pathButton: byId("path"),
  crumbs: byId("crumbs"),
  upList: byId("up-list"),
  first: byId("first"),
  clear: byId("clear"),
  fileList: byId("file-list"),
  trashLink: byId("trash-link"),
  trashView: byId("trash-view"),
  back: byId("back"),
  emptyTrash: byId("empty-trash"),
  panel: byId("panel"),
  sample: byId("sample"),
  add: byId("add"),
  present: /** @type {HTMLButtonElement} */ (byId("present")),
  presentCard: /** @type {HTMLButtonElement} */ (byId("present-card")),
  polite: byId("polite"),
  pick: /** @type {HTMLInputElement} */ (byId("pick")),
  pickDir: /** @type {HTMLInputElement} */ (byId("pick-dir")),
  addFolder: byId("add-folder"),
};
/** The root's empty tile as the page ships it: a folder says its own, and the root's comes back. */
const ROOT_EMPTY = [els.emptyTitle.textContent ?? "", els.emptyLine.textContent ?? ""];
/** Select mode's hook (library/select.js): runs after every list paint, to draw its checkboxes. @type {(() => void) | null} */
let after = null;
// The bottom panel's height, so a toast sits just above it however its buttons stack (library.css --toast-lift).
new ResizeObserver(() => document.body.style.setProperty("--panel", `${els.panel.offsetHeight}px`)).observe(els.panel);

/** The open folder: `/library?f=<id>`, so Back, reload and a shared link land in it; null is the root. */
const folderOf = () => new URLSearchParams(location.search).get("f");
let folderId = folderOf();
/** @type {List | null} */
let list = M.cached(store.get(CACHE), folderId);
let etag = list ? store.get(CACHE_TAG) : null;
let offline = false;
let view = "files";
let sort = prefs?.getItem(SORT_KEY) ?? "updated";
if (!["updated", "name", "size", "kind"].includes(sort)) sort = "updated";
/** The sort turned over: choosing the same sort twice flips it, as a Finder column header does. */
let reverse = prefs?.getItem(`${SORT_KEY}.reverse`) === "1";
/** The name filter's text (library/folders.js sets it); rows and folders show only the names that hold it. */
let filterText = "";

// ---- Toasts: core/toast.js draws them; the page times the ones with an action and pauses them under the pointer. ----
/** @type {HTMLElement | null} */
let shown = null;
const toaster = createToaster({
  createElement: (/** @type {string} */ tag) => document.createElement(tag),
  body: {
    append: (/** @type {HTMLElement} */ node) => {
      shown = node;
      document.body.append(node);
      lift();
    },
  },
});

/**
 * An open sheet is modal: the page under it is inert, so a toast there could not be pressed. The toast moves into the
 * sheet, where nothing is inert, and into the top layer above it as a popover; when no sheet is open it goes back.
 * Every dialog on the page is a sheet.
 */
function lift() {
  const open = document.querySelector("dialog[open]");
  if (!shown?.isConnected) return;
  // append moves the node, and a move hides a shown popover, so showPopover never finds it open.
  (open ?? document.body).append(shown);
  shown.popover = open && "manual";
  if (open) shown.showPopover();
}
/** The one Undo that a toast offers right now; Cmd+Z runs it while that toast shows. @type {(() => void) | null} */
let undoing = null;
let undoKind = "";

/** @param {import("./core/toast.js").Toast} t */
const say = (t) => {
  undoing = null;
  toaster(t);
};

/** A toast with an action, gone after `ms` unless the pointer or focus rests on it. */
function held(/** @type {import("./core/toast.js").Toast} */ t, /** @type {number} */ ms) {
  toaster(t);
  const node = shown;
  if (!node) return;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const leave = () => {
    if (!node.isConnected) return;
    node.classList.add("out");
    setTimeout(() => node.remove(), 200);
  };
  const run = () => {
    clearTimeout(timer);
    timer = setTimeout(leave, ms);
  };
  for (const type of ["pointerenter", "focusin"]) node.addEventListener(type, () => clearTimeout(timer));
  for (const type of ["pointerleave", "focusout"]) node.addEventListener(type, run);
  run();
}

/**
 * An Undo toast: one level, so a second press does nothing.
 * @param {string} title @param {string} body @param {() => void} revert @param {number} [ms] @param {string} [kind]
 */
function undoToast(title, body, revert, ms = UNDO_MS, kind = "") {
  let once = () => {
    once = () => {};
    undoing = null;
    revert();
  };
  held({ title, body, action: { label: T.undo, run: () => once() } }, ms);
  undoing = () => once();
  undoKind = kind;
}

const reloadAction = { label: T.reload, run: () => location.reload() };
const notLoaded = () => say({ title: T.notLoaded, body: T.reloadLine, action: reloadAction, error: true });
const sayOffline = () => say({ title: T.offline, body: T.offlineBody });

// ---- Writes ---------------------------------------------------------------------------------------------------------
/** Moved by every list read and by each write's start and end: a read that sees it move was overtaken, and is dropped. */
let generation = 0;
const channel = "BroadcastChannel" in globalThis ? new BroadcastChannel("bloop-library") : null;

/** Offline is known from a failed request: writes are refused up front, and nothing queues. */
function guard() {
  if (offline) sayOffline();
  return !offline;
}

/** A library action other than Clear's own ends the Clear's long Undo. */
function settle() {
  if (undoKind === "cleared") undoing = null;
  undoKind = "";
}

/**
 * One write. Its answer clears the offline mark; another tab is told to refetch. The list it changes in place is no
 * longer the one the ETag names, so the next read asks without it: a 304 then would keep a list the server never had.
 * @param {"POST" | "PATCH" | "PUT" | "DELETE"} method @param {string} path @param {unknown} [body] @param {Record<string, string>} [extra]
 */
async function send(method, path, body, extra) {
  etag = null;
  generation++;
  const answer = await net.call(method, path, body, extra);
  generation++;
  if (answer.ok) {
    offline = false;
    channel?.postMessage("changed");
  } else if (answer.code === "offline") {
    offline = true;
  }
  return answer;
}

/** A refused write as its toast; the row was already put back, and focus stays. @param {{code: string}} answer */
function refuse(answer) {
  if (answer.code === "handled") return; // the caller already said why
  if (answer.code === "offline") return sayOffline();
  if (answer.code === "auth_required") return toSignIn();
  if (answer.code === "account_deleting") return void load();
  if (answer.code === "not_found") return say({ title: T.gone, body: "" });
  if (answer.code === "up_next_full") return say({ title: T.fullTitle, body: fullLine(list?.limits.upNext ?? 0) });
  // The Sample Deck's refusals (seam: library, POST /sample): it is a file like any other.
  if (answer.code === "library_full" || answer.code === "quota_exceeded")
    return say({ title: T.noSpace, body: T.noSpaceBody, error: true });
  if (answer.code === "service_busy") return say({ title: T.paused, body: T.pausedBody });
  say({ title: T.notSaved, body: T.checkConnection, error: true });
}

const toSignIn = () => location.assign("/signin?next=/library");
const fileRow = (/** @type {string} */ id) => (list ? M.findRow(list, id) : null);
const path = (/** @type {string} */ id) => `/api/library/${encodeURIComponent(id)}`;

/**
 * Applies `next` at once, then sends the write; a refusal puts `list` back as it was before.
 * @param {List} next @param {"POST" | "PATCH" | "PUT"} method @param {string} url @param {unknown} body
 */
async function optimistic(next, method, url, body) {
  if (!list || !guard()) return null;
  settle();
  const before = list;
  list = next;
  render();
  const answer = await send(method, url, body);
  if (!answer.ok) {
    list = before;
    render();
    refuse(answer);
    return null;
  }
  return answer.value;
}

/** Ticks or unticks a file; the 13th stays off with its toast. @param {string} id @param {boolean} on */
async function setTick(id, on) {
  if (!list) return;
  const result = M.tick(list.upNext, id, on, list.limits.upNext);
  if (result.full) {
    render();
    return say({ title: T.fullTitle, body: fullLine(list.limits.upNext) });
  }
  const row = await optimistic(M.withOrder(list, result.order), "PATCH", path(id), { selected: on });
  if (row && list) {
    list = M.withRow(list, row);
    paint(list, view);
  }
}

/** @param {string[]} order the Up Next order to store, whole (reorder, Clear and its Undo) */
async function setOrder(order) {
  if (!list) return null;
  const answer = await optimistic(M.withOrder(list, order), "PUT", "/api/library/up-next", { ids: order });
  if (answer && list && Array.isArray(answer.upNext)) {
    list = M.withOrder(list, answer.upNext);
    paint(list, view);
  }
  return answer;
}

/** Moves an Up Next file by `delta` and says where it landed. @param {string} id @param {number} delta */
async function moveBy(id, delta) {
  if (!list) return;
  const order = M.move(list.upNext, id, delta);
  if (order === list.upNext) return;
  const row = fileRow(id);
  setText(els.polite, positionText(row?.name ?? "", order.indexOf(id) + 1, order.length));
  await setOrder(order);
}

async function clearUpNext() {
  if (!list || list.upNext.length === 0) return;
  const before = list.upNext;
  if (await setOrder([])) undoToast(T.cleared, "", () => void setOrder(before), CLEARED_MS, "cleared");
}

/** Moves a file to the trash at once, with Undo that puts it back in its Up Next place. @param {string} id */
async function trashFile(id) {
  if (!list) return;
  const at = list.upNext.indexOf(id);
  const next = focusAfter(id);
  const done = await optimistic(M.withoutRows(list, [id]), "POST", `${path(id)}/trash`, {});
  if (!done) return;
  byKey(next)?.focus();
  if (lostFocus()) focusTitle(els.title);
  /** @type {unknown[]} */
  const left = Array.isArray(done.leftScreens) ? done.leftScreens : [];
  const labels = left.filter((l) => typeof l === "string");
  undoToast(T.movedTitle, labels.length ? `It also left ${labels.join(", ")}.` : "", async () => {
    const back = await send("POST", `${path(id)}/restore`, {});
    if (!back.ok) return refuse(back);
    // Back at its old place in Up Next as it is now, so a tick or a move made since stays.
    if (at >= 0 && list) await send("PUT", "/api/library/up-next", { ids: M.reinsert(list.upNext, id, at) });
    await load();
  });
  void load();
}

/** The data-key focus goes to when a row leaves: the next row's, else the one before. @param {string} id */
function focusAfter(id) {
  const item = document.activeElement?.closest("li");
  if (!item || item.getAttribute("data-id") !== id) return null;
  return (item.nextElementSibling ?? item.previousElementSibling)?.querySelector(".lib-open")?.getAttribute("data-key");
}

/** The control a repaint drew for `key`, standing in for the one it replaced. @param {string | null | undefined} key */
const byKey = (key) =>
  key ? /** @type {HTMLElement | null} */ (document.querySelector(`[data-key="${CSS.escape(key)}"]`)) : null;

/** Renames in place; the extension stays the file's. @param {string} id @param {string} base @param {boolean} [quiet] an Undo's own rename says nothing */
async function rename(id, base, quiet = false) {
  const row = fileRow(id);
  if (!list || !row) return false;
  const was = row.ext && row.name.endsWith(`.${row.ext}`) ? row.name.slice(0, -row.ext.length - 1) : row.name;
  const named = { ...row, name: row.ext ? `${base}.${row.ext}` : base };
  const answer = await optimistic(M.withRow(list, named), "PATCH", path(id), { name: base });
  if (answer && list) {
    list = M.withRow(list, answer);
    paint(list, view);
    if (!quiet) undoToast(T.renamed, "", () => void rename(id, was, true));
  }
  return !!answer;
}

/** The original as the browser's own download (a `/p/` original link, library.md section 4). @param {string} id */
async function download(id) {
  const answer = await send("POST", `${path(id)}/preview`, { asset: "original" });
  if (!answer.ok) return refuse(answer);
  // transitional: P1: the link is on FILE_ORIGIN, where `download` is ignored: until the /p/ handler answers an
  // original with `Content-Disposition: attachment`, an inline PDF or picture opens in a new tab, never over this page.
  const link = el("a", { href: String(answer.value.base), download: "", target: "_blank", rel: "noopener" });
  document.body.append(link);
  link.click();
  link.remove();
}

// ---- Loading -------------------------------------------------------------------------------------------------------
/** @type {ReturnType<typeof setTimeout> | undefined} */
let slowTimer;

/** Refetches the list (conditional), and paints what changed. @param {boolean} [quiet] a refresh nobody waits for */
async function load(quiet = false) {
  const cold = !list;
  if (cold && !quiet) slowTimer ??= setTimeout(() => setText(els.note, T.slow), SLOW_MS);
  const query = `/api/library?sort=${sort}${reverse ? "&reverse=1" : ""}${folderId ? `&folder=${encodeURIComponent(folderId)}` : ""}`;
  const mine = ++generation;
  const answer = await net.call("GET", query, undefined, etag && list ? { "If-None-Match": etag } : {});
  if (mine !== generation) return;
  clearTimeout(slowTimer);
  slowTimer = undefined;
  setText(els.note, "");
  if (answer.ok) {
    offline = false;
    if (answer.status !== 304) {
      list = /** @type {List} */ (answer.value);
      etag = answer.headers.get("ETag");
      store.set(CACHE, JSON.stringify(list));
      if (etag) store.set(CACHE_TAG, etag);
    }
    show(els.card, false);
    els.body.classList.remove("is-deleting");
    render();
    return;
  }
  if (answer.code === "auth_required") return toSignIn();
  if (answer.code === "account_deleting") return deleting(Number(answer.body?.deleteAfter));
  // The folder was trashed or never existed: the root, with a line saying so.
  if (answer.code === "not_found" && folderId) {
    say({ title: T.folderGone, body: "" });
    return go(null, "replace");
  }
  if (answer.code === "offline") {
    const was = offline;
    offline = true;
    if (list && !was) sayOffline();
  }
  if (!list && !quiet) failed();
}

/** @param {string} title @param {string} line @param {string} action @param {() => void} run @param {boolean} alert */
function showCard(title, line, action, run, alert) {
  setText(els.cardTitle, title);
  setText(els.cardLine, line);
  show(els.cardLine, !!line);
  setText(els.cardAction, action);
  els.cardAction.onclick = run;
  if (alert) els.card.setAttribute("role", "alert");
  else els.card.removeAttribute("role");
  show(els.card, true);
}

function failed() {
  els.body.classList.add("is-failed");
  showCard(
    T.failedTitle,
    T.checkConnection,
    T.tryAgain,
    () => {
      els.body.classList.remove("is-failed");
      show(els.card, false);
      void load();
    },
    true,
  );
}

/** The deletion grace: only the card and Cancel Deletion (plan 7.4). @param {number} at */
function deleting(at) {
  els.body.classList.add("is-deleting");
  els.body.classList.remove("is-loading");
  showCard(
    Number.isFinite(at) ? deletingLine(at) : "",
    "",
    T.cancelDeletion,
    async () => {
      const answer = await send("POST", "/api/me/restore", {});
      if (!answer.ok) return refuse(answer);
      await load();
    },
    false,
  );
  focusTitle(els.cardTitle);
}

// ---- Painting -------------------------------------------------------------------------------------------------------
const glyph = (/** @type {string} */ name) =>
  icon(
    GLYPHS[/** @type {keyof typeof GLYPHS} */ (name)] ??
      ICONS[/** @type {keyof typeof ICONS} */ (name)] ??
      ICONS["file-text"],
  );

/** All Files' rows as painted: library/intake.js puts the files being added there before the server lists them. @type {(rows: Row[]) => Row[]} */
let rowsOf = (rows) => rows;

/** The 40 px tile: slide 1 once prepared, the kind glyph before, the loader over it while uploading. @param {Row} row */
function tile(row) {
  if (row.upload !== undefined)
    return el("span", { class: "thumb lib-loading" }, [loader(row.name, row.thumb ?? null)]);
  const plain = () => el("span", { class: "thumb" }, [glyph(M.glyphOf(row))]);
  if (!row.thumb || list?.switches.previews !== "on") return plain();
  const img = el("img", { class: `thumb${isPaged(row.ext) ? " fit" : ""}`, src: row.thumb, alt: "" });
  // A link that lapsed or a thumbnail not written yet shows the glyph, never the broken-image box.
  img.addEventListener("error", () => img.replaceWith(plain()), { once: true });
  return img;
}

/** Line 2: kind · size · date, then the chip and its reason, or the fonts note. @param {Row} row @param {string[]} words kind, size, date */
function line(row, words) {
  const s = M.status(row);
  const parts = [];
  const rest = [];
  if (words.length) {
    const [kind, size, date] = words;
    parts.push(el("span", { class: "lib-kind" }, [kind ?? ""]), el("span", { class: "lib-size" }, [size ?? ""]));
    if (date) rest.push(el("span", { class: "lib-date" }, [date]));
  }
  if (s.chip) rest.push(el("span", { class: `lib-chip ${s.tone}` }, [s.chip]));
  if (s.reason) rest.push(el("span", { class: "lib-reason" }, [s.reason]));
  if (rest.length) parts.push(el("span", { class: "lib-rest" }, rest));
  // The note is a glyph beside the truncating text, never inside it; the words are its accessible name.
  const flag = s.fonts
    ? [el("span", { class: "lib-flag" }, [glyph("triangle-alert"), el("span", { class: "lib-flag-words" }, [s.fonts])])]
    : [];
  return el("span", { class: "small lib-line" }, [el("span", { class: "lib-text" }, parts), ...flag]);
}

/**
 * One row: the row button (preview), then the tick and More beside it, never nested (library.md section 2). Names
 * reach the DOM as text only.
 * @param {Row} row @param {"up" | "all"} where @param {number} [n] the Up Next number
 */
function rowItem(row, where, n) {
  const key = `${where}:${row.id}`;
  const words = M.rowLine(row, Date.now()).split(" · ").filter(Boolean);
  const open = el("button", { class: "row lib-open", type: "button", "data-key": `${key}:open` }, [
    ...(n ? [el("span", { class: "lib-n", "aria-hidden": "true" }, [String(n)])] : []),
    // All Files lists kind and size as columns on a desk (app.css .row-cols); Up Next's 280 card has no room.
    ...rowBody(tile(row), M.nameParts(row.name), line(row, words), where === "all" ? words.slice(0, 2) : []),
  ]);
  const tickSlot = M.canTick(row)
    ? el("label", { class: "lib-tick" }, [
        el("input", {
          type: "checkbox",
          "data-key": `${key}:tick`,
          "aria-label": `${T.upNextFor}${row.name}`,
          ...(row.selected ? { checked: "" } : {}),
        }),
        icon(ICONS.check),
      ])
    : el("span", { class: "lib-tick" });
  const moreButton = el(
    "button",
    {
      class: "lib-more",
      type: "button",
      "data-key": `${key}:more`,
      "aria-haspopup": "dialog",
      "aria-label": `${T.moreFor}${row.name}`,
    },
    [glyph("ellipsis")],
  );
  const parts = [open, tickSlot, moreButton];
  if (where === "up") parts.unshift(el("span", { class: "lib-grip", "aria-hidden": "true" }, [glyph("grip-vertical")]));
  const item = el("li", { class: `lib-item${row.upload !== undefined ? " is-upload" : ""}`, "data-id": row.id }, parts);
  if (row.upload !== undefined) item.setAttribute("data-upload", row.upload);
  return item;
}

/**
 * A folder row: it opens in place (a tap goes in), More beside it holds Rename, Move and Trash. No tick: Up Next is files.
 * @param {M.Folder} f
 */
function folderItem(f) {
  const key = `folder:${f.id}`;
  const open = el("button", { class: "row lib-open", type: "button", "data-key": `${key}:open` }, [
    ...rowBody(
      el("span", { class: "thumb" }, [glyph("folder")]),
      [f.name, ""],
      el("span", { class: "small lib-line" }, [el("span", { class: "lib-text" }, [itemsWord(f.items)])]),
    ),
  ]);
  const more = el(
    "button",
    {
      class: "lib-more",
      type: "button",
      "data-key": `${key}:more`,
      "aria-haspopup": "dialog",
      "aria-label": `${T.moreFor}${f.name}`,
    },
    [glyph("ellipsis")],
  );
  return el("li", { class: "lib-item", "data-id": f.id, "data-folder": "" }, [
    open,
    el("span", { class: "lib-tick" }),
    more,
  ]);
}

/**
 * Opens a folder (null: the root) in place. `how`: push adds a history entry, pop follows the browser's own step, replace
 * swaps the entry.
 * @param {string | null} id @param {"push" | "pop" | "replace"} [how]
 */
function go(id, how = "push") {
  if (id === folderId && how !== "replace") return;
  folderId = id;
  filterText = "";
  for (const name of ["select", "folders"]) void loaded[name]?.then((m) => m?.reset());
  if (how !== "pop")
    history[how === "push" ? "pushState" : "replaceState"](
      null,
      "",
      id ? `/library?f=${encodeURIComponent(id)}` : "/library",
    );
  list = M.cached(store.get(CACHE), id);
  etag = null;
  setText(els.title, T.title);
  render();
  focusTitle(els.title);
  void load();
}

/** Focus survives a repaint: the control with the same key gets it back. */
function keep(/** @type {() => void} */ paintFn) {
  const key = document.activeElement?.getAttribute("data-key");
  paintFn();
  byKey(key)?.focus({ preventScroll: true });
}

/** @type {IntersectionObserver | null} */
let pager = null;

function render() {
  keep(() => paint(list, view));
  watch();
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
  const everything = rowsOf(M.allRows(shown));
  const upRows = M.upNextRows(shown);
  const folder = shown.folder ?? null;
  const name = (/** @type {{name: string}} */ n) => n.name.toLowerCase().includes(filterText);
  const rows = filterText ? everything.filter(name) : everything;
  const folders = (filterText ? shown.folders?.filter(name) : shown.folders) ?? [];
  // The library is empty only at the root with nothing in it; an empty folder keeps its place, and Up Next with it.
  const bare = everything.length + (shown.folders?.length ?? 0) === 0;
  const empty = bare && !folder;
  els.body.classList.toggle("is-empty", empty);
  if (at === "files") {
    setText(els.title, folder?.name ?? T.title);
    show(els.back, !!folder);
    show(els.pathButton, !!folder);
    // On a desk the way up is the crumbs, each a drop target for what is dragged (library/select.js).
    els.crumbs.replaceChildren(
      ...(folder
        ? [{ id: "", name: T.title }, ...(shown.path ?? [])].map((step, i, all) =>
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
          )
        : []),
    );
  }
  setText(els.emptyTitle, folder ? T.emptyFolder : (ROOT_EMPTY[0] ?? ""));
  setText(els.emptyLine, folder ? T.emptyFolderLine : (ROOT_EMPTY[1] ?? ""));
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
  els.add.className = `btn ${bare ? "primary" : "secondary"}`;
  show(els.present, !empty);
  els.present.disabled = false;
  els.presentCard.disabled = false;

  // A live drag owns Up Next's rows until the drop, which paints the order it leaves (reorder.js).
  if (!els.upList.querySelector(".is-dragging"))
    els.upList.replaceChildren(...upRows.map((r, i) => rowItem(r, "up", i + 1)));
  show(els.clear, upRows.length > 0);
  const first = upRows[0];
  els.first.replaceChildren(...(first ? [T.opensFirst, el("strong", {}, [first.name])] : []));
  els.fileList.replaceChildren(...folders.map(folderItem), ...rows.map((r) => rowItem(r, "all")));
  after?.();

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

// ---- Live updates: the socket while a row uploads or prepares, a 10 s poll when it cannot connect ------------------
/** @type {ReturnType<typeof setInterval> | undefined} */
let pollTimer;
/** @param {boolean} on */
function polling(on) {
  if (on && pollTimer === undefined) pollTimer = setInterval(() => void load(true), POLL_MS);
  if (!on) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
}

/** True while some row is on its way: an upload, a check, or a conversion. */
const busy = () => !!list && M.allRows(list).some((r) => M.pending(r) || r.derived.state === "preparing");

function watch() {
  const on = busy();
  if (!on && !loaded.socket) return polling(false);
  void need("socket").then((socket) => {
    if (socket) socket.watch(busy());
    else polling(busy());
  });
}

// ---- Lazy modules: one import() each, fetched on the first intent; a failed one falls back (library.md section 10) --
/** @typedef {{start: (page: typeof PAGE) => any}} Lazy */
/** @type {Record<string, () => Promise<Lazy | null>>} */
const modules = {
  menu: () => import("./library/menu.js"),
  trash: () => import("./library/trash.js"),
  sort: () => import("./library/sort.js"),
  preview: () => import("./library/preview.js"),
  present: () => import("./library/present.js"),
  socket: () => import("./library/socket.js"),
  reorder: () => import("./library/reorder.js"),
  sample: () => import("./library/sample.js"),
  more: () => import("./library/more.js"),
  intake: () => import("./library/intake.js"),
  folders: () => import("./library/folders.js"),
  select: () => import("./library/select.js"),
};
/** @type {Record<string, Promise<any> | undefined>} */
const loaded = {};
/** The started module, or null when it did not load (the caller falls back). @param {string} name @returns {Promise<any>} */
function need(name) {
  const fetchModule = modules[name];
  if (!fetchModule) return Promise.resolve(null);
  loaded[name] ??= fetchModule()
    .then((m) => (m ? m.start(PAGE) : null))
    .catch((error) => {
      console.error(`library/${name} failed`, error);
      loaded[name] = undefined;
      return null;
    });
  return loaded[name];
}

/** The started module for an action with no fallback; when it did not load, the toast says so. @param {string} name */
async function ready(name) {
  const started = await need(name);
  if (!started) notLoaded();
  return started;
}

/** A row's menu, or the rename field straight away (F2). @param {string} id @param {HTMLElement | null} opener @param {"menu" | "rename"} [mode] */
async function openMenu(id, opener, mode = "menu") {
  (await ready("menu"))?.open(id, opener, mode);
}

/** The lazy sheets' stylesheet, once; a failed load leaves the sheet unstyled and tries again next time. */
// transitional: U: core/lazy.js `styled` is this loader, but importing it costs this first load more than its size
// limit leaves; the switch is measured again with the move to U's core/api.js.
let sheetsCss = /** @type {Promise<void> | null} */ (null);
const sheetStyles = () =>
  (sheetsCss ??= new Promise((done) => {
    const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/css/library-sheets.css" });
    link.onload = () => done();
    link.onerror = () => {
      link.remove();
      sheetsCss = null;
      done();
    };
    document.head.append(link);
  }));

/**
 * A modal sheet (a `<dialog>`): Escape, Close and the backdrop close it, and focus returns to its opener (plan 7.3).
 * @param {string} labelledBy @param {(Node)[]} parts @param {HTMLElement | null} opener @param {string} [cls]
 */
async function sheet(labelledBy, parts, opener, cls = "") {
  await sheetStyles();
  const dialog = el("dialog", { class: `lib-sheet glass ${cls}`.trim(), "aria-labelledby": labelledBy }, parts);
  dialog.addEventListener("click", (e) => {
    // The backdrop's click lands on the dialog itself, outside its box; the box's own padding is not the backdrop.
    const box = dialog.getBoundingClientRect();
    const outside = e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom;
    if ((e.target === dialog && outside) || /** @type {Element} */ (e.target).closest("[data-close]")) dialog.close();
  });
  // A repaint while the sheet is open replaces a row's opener; its data-key finds the one drawn in its place.
  const key = opener?.getAttribute("data-key");
  dialog.addEventListener("close", () => {
    lift();
    dialog.remove();
    const back = opener?.isConnected ? opener : byKey(key);
    if (back) back.focus();
    else if (lostFocus()) focusTitle(els.title);
  });
  document.body.append(dialog);
  dialog.showModal();
  lift();
  const title = /** @type {HTMLElement | null} */ (dialog.querySelector("[tabindex='-1']"));
  if (title) focusTitle(title);
  return dialog;
}

/** A sheet's Close: the quiet x. */
const closer = () =>
  el("button", { class: "lib-x", type: "button", "aria-label": "Close", "data-close": "" }, [glyph("x")]);

// ---- Uploads: U's pill, by intent ----------------------------------------------------------------------------------
/** @type {Promise<{add: (files: Iterable<File>, how?: {tick?: boolean}) => number[]} | null> | null} */
let pill = null;
function uploads() {
  if (!list) return Promise.resolve(null);
  const maxMB = Math.floor(list.limits.maxFileBytes / MIB);
  pill ??= import("./core/upload-pill.js")
    .then((m) =>
      m.mountUploads({
        maxMB,
        upNext: (/** @type {string} */ id) => setTick(id, true),
        trigger: els.add,
        onBatch: (/** @type {import("./core/upload.js").Batch} */ batch) =>
          void need("intake").then((i) => i?.onBatch(batch)),
      }),
    )
    .catch(() => {
      pill = null;
      say({ title: T.uploadNotLoaded, body: T.reloadLine, action: reloadAction, error: true });
      return null;
    });
  return pill;
}

/** Add Files explains a paused switch or a full library instead of opening the picker (library.md section 7). */
function canAdd() {
  if (!list) return false;
  if (list.switches.uploads !== "on") {
    say({ title: T.paused, body: T.pausedBody });
    return false;
  }
  if (quotaShare(list.quota) >= 1) {
    say({ title: T.noSpace, body: T.noSpaceBody, error: true });
    return false;
  }
  return guard();
}

/** Files from the picker, a paste or a drop (entries, for folders): screened, walked and added by intake. @param {Iterable<any>} sources @param {boolean} [tick] */
async function addFiles(sources, tick = false) {
  const chosen = [...sources];
  if (chosen.length === 0) return;
  const intake = await ready("intake");
  await intake?.add(chosen, tick);
  setTimeout(() => void load(true), 1500);
}

// ---- Events ----------------------------------------------------------------------------------------------------------
/** The row id and part a control belongs to. @param {EventTarget | null} target */
function partOf(target) {
  const node = /** @type {Element | null} */ (target instanceof Element ? target : null);
  const item = node?.closest("li[data-id]");
  if (!item) return null;
  const id = item.getAttribute("data-id") ?? "";
  const part = node?.closest(".lib-open")
    ? "open"
    : node?.closest(".lib-more")
      ? "more"
      : node?.closest(".lib-grip")
        ? "grip"
        : "";
  return {
    id,
    part,
    item,
    up: !!item.closest("#up-list"),
    upload: item.getAttribute("data-upload"),
  };
}

/** The intent that fetches a module: pointerdown, or focus for the buttons that name one. @param {Event} e */
function intent(e) {
  const t = /** @type {Element | null} */ (e.target instanceof Element ? e.target : null);
  if (!t) return;
  const at = partOf(t);
  if (at?.part === "more") void need("menu");
  if (at?.part === "open" && e.type === "pointerdown") void need("preview").then((p) => p?.prefetch(at.id));
  if (at?.part === "grip" && e.type === "pointerdown")
    void need("reorder").then((r) => r?.grab(/** @type {PointerEvent} */ (e), at.id));
  if (t.closest("#sort")) void need("sort");
  if (t.closest("#new-folder, #filter-open, #path")) void need("folders");
  if (t.closest("#select")) void need("select");
  if (t.closest("#present, #present-card")) void need("present");
  if (t.closest("#add, #add-folder, #sample")) void need("intake");
  if (t.closest("#sample")) void need("sample");
}
const main = byId("main");
main.addEventListener("pointerdown", intent);
main.addEventListener("focusin", intent);

main.addEventListener("change", (e) => {
  const box = /** @type {HTMLInputElement} */ (e.target);
  const at = partOf(box);
  if (box.type === "checkbox" && at) void setTick(at.id, box.checked);
});

/** Opens a row: a folder in place, a file in the preview (the download when the preview did not load). @param {string} id @param {HTMLElement | null} opener */
async function openRow(id, opener) {
  if (list?.folders?.some((f) => f.id === id)) return go(id);
  const row = fileRow(id);
  if (!row || row.upload !== undefined || M.pending(row)) return;
  const preview = await need("preview");
  if (preview) preview.open(id, opener);
  else if (!row.disabled) void download(id);
}

main.addEventListener("click", async (e) => {
  const at = partOf(e.target);
  if (!at) return;
  const opener = /** @type {HTMLElement} */ (/** @type {Element} */ (e.target).closest("button"));
  if (at.part === "more") await openMenu(at.id, opener);
  if (at.part === "open" && !at.upload) await openRow(at.id, opener);
});

main.addEventListener("keydown", (e) => {
  const at = partOf(e.target);
  if (at?.part !== "open" || at.upload) return;
  const row = fileRow(at.id);
  if (!row) return;
  if (e.key === " ") {
    e.preventDefault();
    if (M.canTick(row)) void setTick(row.id, !row.selected);
  } else if (at.up && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    e.preventDefault();
    void moveBy(row.id, e.key === "ArrowUp" ? -1 : 1);
  }
});

addEventListener("keydown", (e) => {
  if (!(e.key === "z" || e.key === "Z") || !(e.metaKey || e.ctrlKey) || e.shiftKey) return;
  if (/** @type {Element} */ (e.target).closest?.("input, textarea")) return;
  if (undoing && shown?.isConnected) {
    e.preventDefault();
    undoing();
  }
});

els.clear.addEventListener("click", () => void clearUpNext());
els.add.addEventListener("click", () => {
  if (canAdd()) els.pick.click();
});
els.pick.addEventListener("change", () => {
  void addFiles(els.pick.files ?? []);
  els.pick.value = "";
});
// Upload Folder: a picked folder arrives flat, each file with its path; iOS Safari cannot pick one, so there is no button.
if ("webkitdirectory" in els.pickDir) {
  show(els.addFolder, true);
  els.addFolder.addEventListener("click", () => canAdd() && els.pickDir.click());
  els.pickDir.addEventListener("change", () => {
    void addFiles(els.pickDir.files ?? []);
    els.pickDir.value = "";
  });
}
els.sample.addEventListener("click", async () => {
  if (guard()) (await ready("sample"))?.add();
});
for (const button of [els.present, els.presentCard]) {
  button.addEventListener("click", async () => {
    const present = await need("present");
    // A failed sheet makes Present the way to /code, whose page says the same thing (present-live.md section 2).
    if (present) present.open(button);
    else location.assign("/code");
  });
}
// The button itself, not e.currentTarget: that is null by the time the module has loaded.
const sortButton = byId("sort");
sortButton.addEventListener("click", async () => (await ready("sort"))?.open(sortButton));
els.trashLink.addEventListener("click", async () => (await ready("trash"))?.open());
// The folder tools: each is its own lazy module, fetched on the first press; Back and the title's path go up and out.
els.back.addEventListener("click", () => {
  if (view === "files") go(list?.path?.at(-2)?.id ?? null);
});
els.pathButton.addEventListener("click", async () => (await ready("folders"))?.pathMenu(els.pathButton));
for (const [id, module, run] of /** @type {const} */ ([
  ["new-folder", "folders", "create"],
  ["filter-open", "folders", "filter"],
  ["select", "select", "start"],
])) {
  const button = byId(id);
  button.addEventListener("click", async () => {
    if (id === "new-folder" && !guard()) return;
    (await ready(module))?.[run](button);
  });
}
addEventListener("popstate", () => go(folderOf(), "pop"));

// Files dropped anywhere on the page, or pasted outside a text field, join the uploads; a drop onto Up Next also
// ticks them. Only a drag that carries files counts: a row dragged inside the page never shows the target.
const hasFiles = (/** @type {DragEvent} */ e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
for (const type of ["dragenter", "dragover", "dragleave", "drop"]) {
  addEventListener(type, (event) => {
    const e = /** @type {DragEvent} */ (event);
    if (!hasFiles(e)) return;
    e.preventDefault();
    const take = !!list && view === "files" && !els.body.classList.contains("is-deleting");
    const up = e.target instanceof Element && !!e.target.closest("#up");
    if (e.type === "dragenter") void need("intake");
    if (e.type === "drop" && take && canAdd()) {
      // The entries are read inside the event: its items are gone once it ends. A browser with no entries gives files.
      const items = [...(e.dataTransfer?.items ?? [])];
      void addFiles(
        items.flatMap((i) => i.webkitGetAsEntry?.() ?? i.getAsFile() ?? []),
        up,
      );
    }
    void import("./core/drag.js").then((m) => m.hint(e.type, take, up)).catch(() => {});
  });
}
addEventListener("paste", (e) => {
  const files = e.clipboardData?.files;
  const field = /** @type {Element} */ (e.target).closest?.("input, textarea, [contenteditable]");
  if (!files?.length || view !== "files" || field) return;
  e.preventDefault();
  if (canAdd()) void addFiles(files);
});

addEventListener("online", () => void load(true));
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void load(true));
if (channel) channel.onmessage = () => void load(true);
addEventListener("pageshow", (e) => e.persisted && void load(true));

/** What a lazy module may use: the state, the writes, the parts they share. */
const PAGE = {
  els,
  net,
  list: () => list,
  row: fileRow,
  setList: (/** @type {List} */ next) => {
    list = next;
    render();
  },
  get view() {
    return view;
  },
  set view(v) {
    view = v;
    els.body.classList.toggle("is-trash", v === "trash");
  },
  get sort() {
    return sort;
  },
  get reverse() {
    return reverse;
  },
  /** The same sort chosen again turns over; another sort starts from its own first direction. @param {string} v */
  set sort(v) {
    reverse = v === sort && !reverse;
    sort = v;
    prefs?.setItem(SORT_KEY, v);
    prefs?.setItem(`${SORT_KEY}.reverse`, reverse ? "1" : "0");
  },
  open: openRow,
  load,
  render,
  need,
  go,
  undoToast,
  get folder() {
    return folderId;
  },
  get filter() {
    return filterText;
  },
  set filter(text) {
    filterText = text;
    render();
  },
  set after(/** @type {typeof after} */ fn) {
    after = fn;
  },
  polling,
  say,
  refuse,
  guard,
  send,
  sheet,
  closer,
  glyph,
  tile,
  setTick,
  moveBy,
  trashFile,
  rename,
  download,
  openMenu,
  path,
  polite: (/** @type {string} */ text) => setText(els.polite, text),
  uploads,
  set rowsOf(/** @type {typeof rowsOf} */ fn) {
    rowsOf = fn;
  },
};

els.crumbs.addEventListener("click", (e) => {
  const crumb = /** @type {Element} */ (e.target).closest("[data-drop]");
  if (crumb) go(crumb.getAttribute("data-drop") || null);
});
if (list) render();
void load();
// The selection and its keys are the page's on a desk from the first paint, so they load at idle, not on an intent.
setTimeout(() => void need("select"), 0);
