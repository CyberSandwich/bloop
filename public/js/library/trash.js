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
import { nameParts } from "./model.js";
import { load } from "./nav.js";
import { partsOf, render, tile } from "./row-view.js";
import { els, path, read, setView } from "./state.js";
import { guard, refuse, say, send } from "./writes.js";

export function start() {
  const view = /** @type {HTMLElement} */ (els.trashView);
  /** @type {List | null} */
  let trash = null;

  /** Cancel holds focus (core/ask.js): a delete is never one Enter from the question opening. @param {string} title @param {string} line @param {string} action */
  const confirm = async (title, line, action) => (await ask({ title, line, action, rose: true })) !== null;

  /** @param {Row | Folder} row a file, or with `folder` a trashed folder (one row for it and everything it took) @param {boolean} [folder] */
  function rowItem(row, folder = false) {
    const left = deletesIn(row.purgeAfter ?? Date.now(), Date.now());
    /** @type {[Node, [string, string], string]} */
    const [pic, name, line] = folder
      ? [glyphTile(partsOf("folder")), [row.name, ""], `${itemsWord(/** @type {Folder} */ (row).items)} · ${left.text}`]
      : [tile({ .../** @type {Row} */ (row), thumb: undefined }), nameParts(row.name), left.text];
    const more = moreButton(`${T.moreFor}${row.name}`);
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

  async function refresh() {
    const answer = await read("/api/library?view=trash");
    if (!answer.ok) return refuse(answer);
    trash = /** @type {List} */ (answer.value);
    paint();
    void load(true);
  }

  function paint() {
    if (!trash) return;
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
    view.replaceChildren(
      ...(rows.length + folders.length
        ? [el("p", { class: "lib-first" }, [trashRule(days)]), list]
        : [el("div", { class: "lib-empty" }, [el("h2", {}, [T.trashEmpty]), el("p", {}, [trashEmptyLine(days)])])]),
    );
  }

  async function emptyAll() {
    const n = (trash?.files.length ?? 0) + (trash?.folders?.length ?? 0);
    if (n && (await confirm("Empty the Trash?", emptyTrashLine(n), "Empty Trash"))) await purge({ all: true });
  }

  function close() {
    setView("files");
    setText(els.title, T.title);
    show(els.back, false);
    show(els.emptyTrash, false);
    show(view, false);
    view.replaceChildren();
    render();
    focusTitle(els.title);
  }

  els.emptyTrash.addEventListener("click", () => void emptyAll());

  async function open() {
    setView("trash");
    setText(els.title, T.trashTitle);
    show(els.back, true);
    show(view, true);
    view.replaceChildren();
    focusTitle(els.title);
    await refresh();
  }

  // Back is also the folder's way up: library/events.js calls `close` only while the trash is showing.
  return { open, close };
}
