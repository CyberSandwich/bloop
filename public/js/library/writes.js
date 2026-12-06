// /library's writes and their toasts. Every write is optimistic: it paints at once and reverts in the frame its
// refusal arrives. core/toast.js draws the toasts; core/modal.js lifts the one showing as a sheet opens or closes.
/** @import {List} from "./model.js" */
import { fullLine, positionText, T } from "../core/copy-library.js";
import { toast, toastShowing } from "../core/toast.js";
import { el, focusTitle, lostFocus } from "../core/ui.js";
import * as M from "./model.js";
import { byKey, polite, render } from "./row-view.js";
import { api, broadcast, codeOf, els, fileRow, hooks, path, state } from "./state.js";

const UNDO_MS = 8000;
/** "Up Next Cleared" has no trash behind it, so its Undo waits longer (plan 7.3). */
const CLEARED_MS = 30_000;

/** The one Undo that a toast offers right now; Cmd+Z runs it while that toast shows. @type {(() => void) | null} */
let undoing = null;
let undoKind = "";

/** @param {import("../core/toast.js").Toast} t */
export const say = (t) => {
  undoing = null;
  toast(t);
};

/**
 * An Undo toast: one level, so a second press does nothing.
 * @param {string} title @param {string} body @param {() => void} revert @param {number} [ms] @param {string} [kind]
 */
export function undoToast(title, body, revert, ms = UNDO_MS, kind = "") {
  let once = () => {
    once = () => {};
    undoing = null;
    revert();
  };
  toast({ title, body, ms, action: { label: T.undo, run: () => once() } });
  undoing = () => once();
  undoKind = kind;
}

/** The Undo Cmd+Z runs: the showing toast's, else null. */
export const pendingUndo = () => (undoing && toastShowing() ? undoing : null);

export const reloadAction = { label: T.reload, run: () => location.reload() };
export const notLoaded = () => say({ title: T.notLoaded, body: T.reloadLine, action: reloadAction, error: true });
export const sayOffline = () => say({ title: T.offline, body: T.offlineBody });
/** Sign-in comes back to the open folder, as far as src/worker/auth/signin.ts safeNext lets it. */
export const toSignIn = () =>
  location.assign(
    `/signin?next=${encodeURIComponent(state.folder ? `/library?f=${encodeURIComponent(state.folder)}` : "/library")}`,
  );

/** Offline is known from a failed request: writes are refused up front, and nothing queues. */
export function guard() {
  if (state.offline) sayOffline();
  return !state.offline;
}

/** A library action other than Clear's own ends the Clear's long Undo. */
function settle() {
  if (undoKind === "cleared") undoing = null;
  undoKind = "";
}

/**
 * One write. Its answer clears the offline mark; another tab is told to refetch. The list it changes in place is no
 * longer the one the ETag names, so the next read asks without it: a 304 then would keep a list the server never had.
 * @param {"POST" | "PATCH" | "PUT" | "DELETE"} method @param {string} url @param {unknown} [body] @param {Record<string, string>} [headers]
 */
export async function send(method, url, body, headers) {
  state.etag = null;
  state.generation++;
  const answer = await api.call(method, url, { body, headers });
  state.generation++;
  if (answer.ok) {
    state.offline = false;
    broadcast();
  } else if (answer.error === "offline") {
    state.offline = true;
  }
  return answer;
}

/** A refused write as its toast; the row was already put back, and focus stays. @param {{error?: string, code?: unknown}} answer */
export function refuse(answer) {
  const code = codeOf(answer);
  if (code === "handled") return; // the caller already said why
  if (code === "offline") return sayOffline();
  if (code === "auth_required") return toSignIn();
  if (code === "account_deleting") return void hooks.load();
  // Moved, trashed or deleted elsewhere: the list is read again so it shows what is there.
  if (code === "not_found") {
    say({ title: T.gone, body: T.goneLine });
    return void hooks.load(true);
  }
  if (code === "up_next_full") return say({ title: T.fullTitle, body: fullLine(state.list?.limits.upNext ?? 0) });
  // The Sample Deck's refusals (seam: library, POST /sample): it is a file like any other.
  if (code === "library_full" || code === "quota_exceeded")
    return say({ title: T.noSpace, body: T.noSpaceBody, error: true });
  if (code === "service_busy") return say({ title: T.paused, body: T.pausedBody });
  say({ title: T.notSaved, body: T.checkConnection, error: true });
}

/**
 * Applies `next` at once, then sends the write; a refusal puts the list back as it was before.
 * @param {List} next @param {"POST" | "PATCH" | "PUT"} method @param {string} url @param {unknown} body
 */
async function optimistic(next, method, url, body) {
  if (!state.list || !guard()) return null;
  settle();
  const before = state.list;
  state.list = next;
  render();
  const answer = await send(method, url, body);
  if (!answer.ok) {
    state.list = before;
    render();
    refuse(answer);
    return null;
  }
  return answer.value;
}

/** Ticks or unticks a file; the 13th stays off with its toast. @param {string} id @param {boolean} on */
export async function setTick(id, on) {
  const list = state.list;
  if (!list) return;
  const result = M.tick(list.upNext, id, on, list.limits.upNext);
  if (result.full) {
    render();
    return say({ title: T.fullTitle, body: fullLine(list.limits.upNext) });
  }
  const row = await optimistic(M.withOrder(list, result.order), "PATCH", path(id), { selected: on });
  if (row && state.list) {
    state.list = M.withRow(state.list, row);
    render();
    // The box says checked; where the file landed in Up Next is said once, as a move says it.
    if (on) polite(positionText(row.name, result.order.indexOf(id) + 1, result.order.length));
  }
}

/** @param {string[]} order the Up Next order to store, whole (reorder, Clear and its Undo) */
async function setOrder(order) {
  if (!state.list) return null;
  const answer = await optimistic(M.withOrder(state.list, order), "PUT", "/api/library/up-next", { ids: order });
  if (answer && state.list && Array.isArray(answer.upNext)) {
    state.list = M.withOrder(state.list, answer.upNext);
    render();
  }
  return answer;
}

/** Moves an Up Next file by `delta` and says where it landed. @param {string} id @param {number} delta */
export async function moveBy(id, delta) {
  if (!state.list) return;
  const order = M.move(state.list.upNext, id, delta);
  if (order === state.list.upNext) return;
  const row = fileRow(id);
  polite(positionText(row?.name ?? "", order.indexOf(id) + 1, order.length));
  await setOrder(order);
}

export async function clearUpNext() {
  if (!state.list || state.list.upNext.length === 0) return;
  const before = state.list.upNext;
  if (await setOrder([])) undoToast(T.cleared, "", () => void setOrder(before), CLEARED_MS, "cleared");
}

/** Moves a file to the trash at once, with Undo that puts it back in its Up Next place. @param {string} id */
export async function trashFile(id) {
  if (!state.list) return;
  const at = state.list.upNext.indexOf(id);
  const next = focusAfter(id);
  const done = await optimistic(M.withoutRows(state.list, [id]), "POST", `${path(id)}/trash`, {});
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
    if (at >= 0 && state.list)
      await send("PUT", "/api/library/up-next", { ids: M.reinsert(state.list.upNext, id, at) });
    await hooks.load();
  });
  void hooks.load();
}

/** The data-key focus goes to when a row leaves: the next row's, else the one before. @param {string} id */
function focusAfter(id) {
  const item = document.activeElement?.closest("li");
  if (!item || item.getAttribute("data-id") !== id) return null;
  return (item.nextElementSibling ?? item.previousElementSibling)?.querySelector(".lib-open")?.getAttribute("data-key");
}

/** Renames in place; the extension stays the file's. @param {string} id @param {string} base @param {boolean} [quiet] an Undo's own rename says nothing */
export async function rename(id, base, quiet = false) {
  const row = fileRow(id);
  if (!state.list || !row) return false;
  const was = row.ext && row.name.endsWith(`.${row.ext}`) ? row.name.slice(0, -row.ext.length - 1) : row.name;
  const named = { ...row, name: row.ext ? `${base}.${row.ext}` : base };
  const answer = await optimistic(M.withRow(state.list, named), "PATCH", path(id), { name: base });
  if (answer && state.list) {
    state.list = M.withRow(state.list, answer);
    render();
    if (!quiet) undoToast(T.renamed, "", () => void rename(id, was, true));
  }
  return !!answer;
}

/** The original as the browser's own download (a `/p/` original link, design-surfaces.md "Library"). @param {string} id */
export async function download(id) {
  const answer = await send("POST", `${path(id)}/preview`, { asset: "original" });
  if (!answer.ok) return refuse(answer);
  // transitional: P1: the link is on FILE_ORIGIN, where `download` is ignored: until the /p/ handler answers an
  // original with `Content-Disposition: attachment`, an inline PDF or picture opens in a new tab, never over this page.
  const link = el("a", { href: String(answer.value.base), download: "", target: "_blank", rel: "noopener" });
  document.body.append(link);
  link.click();
  link.remove();
}
