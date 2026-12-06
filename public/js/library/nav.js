// /library's navigation: reading the list, opening a folder or a row, the failed and deleting cards, and the live
// updates (the socket while a row uploads or prepares, a 10 s poll when it cannot connect).
/** @import {List} from "./model.js" */
import { deletingLine, T } from "../core/copy-library.js";
import { focusTitle, setText, show } from "../core/ui.js";
import { loaded, need } from "./lazy.js";
import * as M from "./model.js";
import { render } from "./row-view.js";
import { CACHE, CACHE_TAG, codeOf, els, fileRow, listUrl, read, setView, state, store } from "./state.js";
import { download, notLoaded, refuse, say, sayOffline, send, toSignIn } from "./writes.js";

const POLL_MS = 10_000;
const SLOW_MS = 4000;

/** @type {ReturnType<typeof setTimeout> | undefined} */
let slowTimer;

/** Refetches the list (conditional), and paints what changed. @param {boolean} [quiet] a refresh nobody waits for */
export async function load(quiet = false) {
  const cold = !state.list;
  if (cold && !quiet) slowTimer ??= setTimeout(() => setText(els.note, T.slow), SLOW_MS);
  const pages = state.pages;
  const mine = ++state.generation;
  // The ETag names page 1 alone: with later pages loaded, a 304 would keep rows of theirs the server has changed.
  const answer = await read(listUrl(), state.etag && state.list && pages === 1 ? { "If-None-Match": state.etag } : {});
  if (mine !== state.generation) return;
  clearTimeout(slowTimer);
  slowTimer = undefined;
  setText(els.note, "");
  if (answer.ok) {
    state.offline = false;
    if (answer.status !== 304) {
      const first = /** @type {List} */ (answer.value);
      // As many pages as were loaded are read again, so the rows `more` brought in do not vanish.
      let list = first;
      let n = 1;
      for (; n < pages && list.next; n++) {
        const page = await read(listUrl(list.next));
        if (mine !== state.generation) return;
        if (!page.ok) break;
        list = M.appendPage(list, /** @type {List} */ (page.value));
      }
      state.pages = n;
      state.list = list;
      state.etag = answer.headers.get("ETag");
      store.set(CACHE, JSON.stringify(first));
      if (state.etag) store.set(CACHE_TAG, state.etag);
    }
    show(els.card, false);
    els.body.classList.remove("is-deleting");
    render();
    return;
  }
  const code = codeOf(answer);
  if (code === "auth_required") return toSignIn();
  if (code === "account_deleting") return deleting(Number(answer.body?.deleteAfter));
  // The folder was trashed or never existed: the root, with a line saying so.
  if (code === "not_found" && state.folder) {
    say({ title: T.folderGone, body: "" });
    return go(null, "replace");
  }
  if (code === "offline") {
    const was = state.offline;
    state.offline = true;
    if (state.list && !was) sayOffline();
  }
  if (!state.list && !quiet) failed();
}

/**
 * A page state in place of the list: its title takes focus as a page title does (design.md "Accessibility").
 * @param {string} title @param {string} line @param {string} action @param {() => void} run @param {boolean} alert
 */
function showCard(title, line, action, run, alert) {
  setText(els.cardTitle, title);
  setText(els.cardLine, line);
  show(els.cardLine, !!line);
  setText(els.cardAction, action);
  els.cardAction.onclick = run;
  if (alert) els.card.setAttribute("role", "alert");
  else els.card.removeAttribute("role");
  show(els.card, true);
  focusTitle(els.cardTitle);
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
}

/**
 * Opens a folder (null: the root) in place. `how`: push adds a history entry, pop follows the browser's own step, replace
 * swaps the entry.
 * @param {string | null} id @param {"push" | "pop" | "replace"} [how]
 */
export function go(id, how = "push") {
  const trash = state.view === "trash";
  if (id === state.folder && how !== "replace" && !trash) return;
  if (trash) leaveTrash();
  state.folder = id;
  state.filter = "";
  state.pages = 1;
  void loaded.select?.then((m) => m?.reset());
  void loaded.folders?.then((m) => m?.reset());
  if (how !== "pop")
    history[how === "push" ? "pushState" : "replaceState"](
      null,
      "",
      id ? `/library?f=${encodeURIComponent(id)}` : "/library",
    );
  state.list = M.cached(store.get(CACHE), id);
  state.etag = null;
  setText(els.title, T.title);
  render();
  focusTitle(els.title);
  void load();
}

/** Back to the list from the trash view: its own parts go, and the list's paint brings the title and Back. */
export function leaveTrash() {
  setView("files");
  show(els.emptyTrash, false);
  show(els.trashView, false);
  els.trashView.replaceChildren();
}

/** @type {ReturnType<typeof setInterval> | undefined} */
let pollTimer;
/** @param {boolean} on */
export function polling(on) {
  if (on && pollTimer === undefined) pollTimer = setInterval(() => void load(true), POLL_MS);
  if (!on) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
}

/** True while some row is on its way: an upload, a check, or a conversion. */
const busy = () => !!state.list && M.allRows(state.list).some((r) => M.pending(r) || r.derived.state === "preparing");

export function watch() {
  const on = busy();
  if (!on && !loaded.socket) return polling(false);
  void need("socket").then((socket) => {
    if (socket) socket.watch(busy());
    else polling(busy());
  });
}

/**
 * The started module for an action with no fallback; when it did not load, the toast says so.
 * @template {keyof import("./lazy.js").Modules} K @param {K} name
 */
export async function ready(name) {
  const started = await need(name);
  if (!started) notLoaded();
  return started;
}

/** A row's menu, or the rename field straight away (F2). @param {string} id @param {HTMLElement | null} opener @param {"menu" | "rename"} [mode] */
export async function openMenu(id, opener, mode = "menu") {
  (await ready("menu"))?.open(id, opener, mode);
}

/** Opens a row: a folder in place, a file in the preview (the download when the preview did not load). @param {string} id @param {HTMLElement | null} opener */
export async function openRow(id, opener) {
  if (state.list?.folders?.some((f) => f.id === id)) return go(id);
  const row = fileRow(id);
  if (!row || row.upload !== undefined || M.pending(row)) return;
  const preview = await need("preview");
  if (preview) preview.open(id, opener);
  else if (!row.disabled) void download(id);
}
