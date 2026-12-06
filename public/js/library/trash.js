// The trash view (design-surfaces.md "Library"), in place of the list: each file's countdown, Restore and Delete Now in its
// menu, Empty Trash by the title. Deleting asks first (core/ask.js), since nothing undoes it.
/** @import {Folder, List, Row} from "./model.js" */

import { ask } from "../core/ask.js";
import {
  deletesIn,
  emptyTrashLine,
  itemsWord,
  quotaLine,
  T,
  trashEmptyLine,
  trashRule,
  trashUses,
} from "../core/copy-library.js";
import { openMenu } from "../core/menu.js";
import { tile as glyphTile, moreButton, rowBody } from "../core/rows.js";
import { el, focusTitle, setText, show } from "../core/ui.js";
import { appendPage, nameParts } from "./model.js";
import { leaveTrash, load } from "./nav.js";
import { byKey, partsOf, render, tile } from "./row-view.js";
import { codeOf, els, path, read, setView, state } from "./state.js";
import { guard, refuse, say, send } from "./writes.js";

export function start() {
  const view = /** @type {HTMLElement} */ (els.trashView);
  /** @type {List | null} */
  let trash = null;
  /** How many pages are loaded: a refresh reads as many again, so restoring a row never drops the rest. */
  let pages = 1;
  /** Moved by each refresh: a read that sees it move was overtaken. */
  let generation = 0;
  /** @type {IntersectionObserver | null} */
  let pager = null;

  /** Cancel holds focus (core/ask.js): a delete is never one Enter from the question opening. @param {string} title @param {string} line @param {string} action */
  const confirm = async (title, line, action) => (await ask({ title, line, action, rose: true })) !== null;

  /** @param {Row | Folder} row a file, or with `folder` a trashed folder (one row for it and everything it took) @param {boolean} [folder] */
  function rowItem(row, folder = false) {
    const left = deletesIn(row.purgeAfter ?? Date.now(), Date.now());
    /** @type {[Node, [string, string], string]} */
    const [pic, name, line] = folder
      ? [glyphTile(partsOf("folder")), [row.name, ""], `${itemsWord(/** @type {Folder} */ (row).items)} · ${left.text}`]
      : [tile({ .../** @type {Row} */ (row), thumb: undefined }), nameParts(row.name), left.text];
    const more = moreButton(`${T.moreFor}${row.name}`, { "data-key": `trash:${row.id}:more` });
    more.addEventListener("click", () => menu(row, more, folder));
    return el("li", { class: "lib-item", "data-trash": row.id }, [
      el("span", { class: "row" }, [
        ...rowBody(pic, name, el("span", { class: `small${left.soon ? " lib-danger" : ""}` }, [line])),
      ]),
      more,
    ]);
  }

  /** Restore and Delete Now for one file or folder. @param {Row | Folder} row @param {HTMLElement} opener @param {boolean} folder */
  function menu(row, opener, folder) {
    const named = folder ? { folders: [row.id] } : { ids: [row.id] };
    const restore = async () => {
      if (!guard()) return;
      const answer = folder
        ? await send("POST", "/api/library/restore", { folders: [row.id] })
        : await send("POST", `${path(row.id)}/restore`, {});
      if (!answer.ok) return refuse(answer);
      say({ title: T.restored, body: "" });
      await refresh();
    };
    const remove = async () => {
      if (await confirm(`Delete ${row.name}?`, "This can't be undone.", "Delete")) await purge(named);
    };
    openMenu({
      opener,
      label: row.name,
      items: [
        { label: "Restore", icon: partsOf("rotate-ccw"), run: () => void restore() },
        { label: "Delete Now", icon: partsOf("trash-2"), danger: true, run: () => void remove() },
      ],
    });
  }

  /** @param {{ids: string[]} | {folders: string[]} | {all: true}} body */
  async function purge(body) {
    if (!guard()) return;
    const answer = await send("POST", "/api/library/trash/delete", body);
    if (!answer.ok) return refuse(answer);
    await refresh();
  }

  /** The trash's read from `cursor` (a later page) or the top. @param {string | null} [cursor] */
  const trashUrl = (cursor = null) => `/api/library?view=trash${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;

  /** Reads the trash again, as many pages as were loaded; a read overtaken by a newer one, or by leaving, draws nothing. */
  async function refresh() {
    const mine = ++generation;
    const answer = await read(trashUrl());
    if (mine !== generation || state.view !== "trash") return;
    if (!answer.ok) return trash ? refuse(answer) : failed(answer);
    let list = /** @type {List} */ (answer.value);
    let n = 1;
    for (; n < pages && list.next; n++) {
      const page = await read(trashUrl(list.next));
      if (mine !== generation) return;
      if (!page.ok) break;
      list = appendPage(list, /** @type {List} */ (page.value));
    }
    pages = n;
    trash = list;
    paint();
    void load(true);
  }

  /** The next page, when the last row comes into view (library/more.js's way for the list). */
  async function more() {
    const list = trash;
    if (!list?.next) return;
    const mine = generation;
    const answer = await read(trashUrl(list.next));
    if (!answer.ok || trash !== list || mine !== generation) return;
    pages++;
    trash = appendPage(list, /** @type {List} */ (answer.value));
    paint();
  }

  /** The rows' boxes while the first read is on its way (design.md "Loader": a known shape holds its box). */
  function loading() {
    view.replaceChildren(
      el(
        "ul",
        { class: "list lib-list", "aria-hidden": "true" },
        [1, 2, 3, 4].map(() => el("li", { class: "skel" })),
      ),
    );
  }

  /** The first read failed: the card with Try Again, its title taking focus (nav.js's page card, in the trash). @param {{error?: string, code?: unknown}} answer */
  function failed(answer) {
    const code = codeOf(answer);
    if (code === "auth_required" || code === "account_deleting") return refuse(answer);
    const title = el("h2", { tabindex: "-1" }, [T.trashFailed]);
    const again = el("button", { class: "btn primary", type: "button" }, [T.tryAgain]);
    again.addEventListener("click", () => {
      loading();
      focusTitle(els.title);
      void refresh();
    });
    view.replaceChildren(
      el("div", { class: "lib-card", role: "alert" }, [title, el("p", {}, [T.checkConnection]), again]),
    );
    focusTitle(title);
  }

  function paint() {
    // A read that lands after the page left the trash (a folder opened, Back) draws nothing.
    if (!trash || state.view !== "trash") return;
    const days = trash.limits.trashDays;
    const rows = trash.files;
    const folders = trash.folders ?? [];
    setText(
      els.quota,
      trash.trash.bytes > 0 ? trashUses(trash.trash.bytes, trash.quota.limit) : quotaLine(trash.quota),
    );
    show(els.emptyTrash, rows.length + folders.length > 0);
    const list = el("ul", { class: "list lib-list" }, [
      ...folders.map((f) => rowItem(f, true)),
      ...rows.map((r) => rowItem(r)),
    ]);
    // A page added under a focused More gives focus back to the one drawn in its place.
    const key = document.activeElement?.getAttribute("data-key");
    view.replaceChildren(
      ...(rows.length + folders.length
        ? [el("p", { class: "lib-first" }, [trashRule(days)]), list]
        : [el("div", { class: "lib-empty" }, [el("h2", {}, [T.trashEmpty]), el("p", {}, [trashEmptyLine(days)])])]),
    );
    byKey(key)?.focus({ preventScroll: true });
    pager?.disconnect();
    const last = list.lastElementChild;
    if (trash.next && last && "IntersectionObserver" in globalThis) {
      pager = new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && void more());
      pager.observe(last);
    }
  }

  async function emptyAll() {
    // The count is the whole trash's, not only the pages loaded.
    const n = trash?.trash.count ?? 0;
    if (n && (await confirm("Empty the Trash?", emptyTrashLine(n), "Empty Trash"))) await purge({ all: true });
  }

  function close() {
    pager?.disconnect();
    leaveTrash();
    render();
    focusTitle(els.title);
  }

  els.emptyTrash.addEventListener("click", () => void emptyAll());

  async function open() {
    setView("trash");
    setText(els.title, T.trashTitle);
    show(els.back, true);
    show(view, true);
    trash = null;
    pages = 1;
    loading();
    focusTitle(els.title);
    await refresh();
  }

  // Back is also the folder's way up: library/events.js calls `close` only while the trash is showing.
  return { open, close };
}
