// The folder tools (design-surfaces.md "Library"), fetched on the first New Folder, Filter, Path or Move: new and renamed
// folders, trashing and moving files and folders together, the move picker and the path menu. The page itself only draws
// folders and opens one; everything that changes one is here.

import { itemsWord } from "../core/copy-library.js";
import { openMenu as showMenu } from "../core/menu.js";
import { byId, el } from "../core/ui.js";
import { withoutRows } from "./model.js";
import { go, load, openMenu } from "./nav.js";
import { glyph, paintHooks, partsOf, polite, setFilter, setList } from "./row-view.js";
import { head, sheet } from "./sheet.js";
import { codeOf, els, read, state } from "./state.js";
import { guard, refuse, say, send, undoToast } from "./writes.js";

/** What one bulk request takes (src/worker/routes/library.ts): it is one action, applied whole or not at all. */
const FILES_MAX = 400;
const FOLDERS_MAX = 90;
/** How long typing pauses before the filter's count is said. */
const FILTER_SAY_MS = 600;
const NO_MATCH = "Nothing in this folder matches the filter.";

export function start() {
  const url = (/** @type {string} */ id) => `/api/library/folders/${encodeURIComponent(id)}`;

  /** One request for the whole selection; a selection past the caps is told, and nothing is sent. @param {string} path @param {string[]} files @param {string[]} folders @param {object} [extra] */
  async function each(path, files, folders, extra = {}) {
    if (files.length <= FILES_MAX && folders.length <= FOLDERS_MAX)
      return send("POST", path, { files, folders, ...extra });
    say({
      title: "Too Many Selected",
      body: `Choose up to ${FILES_MAX} files and ${FOLDERS_MAX} folders at once.`,
      error: true,
    });
    return { ok: false, code: "handled" };
  }

  /** A new folder in the open one, then its name field, as iOS Files does. */
  async function create() {
    const list = state.list;
    if (!list || !guard()) return;
    const depth = list.limits.folderDepth;
    if ((list.path?.length ?? 0) >= depth)
      return say({ title: "Folders Are Full Here", body: `Folders go ${depth} levels deep.` });
    const made = await send("POST", "/api/library/folders", { name: "Untitled folder", parentId: state.folder });
    if (!made.ok) return refuse(made);
    await load();
    await openMenu(made.value.id, null, "rename");
  }

  /** @param {string} id @param {string} name @param {boolean} [quiet] an Undo's own rename says nothing */
  async function renameFolder(id, name, quiet = false) {
    if (!guard()) return;
    const was = state.list?.folders?.find((/** @type {{id: string}} */ f) => f.id === id)?.name;
    const answer = await send("PATCH", url(id), { name });
    if (!answer.ok) return refuse(answer);
    if (!quiet && was) undoToast("Renamed", "", () => void renameFolder(id, was, true));
    await load(true);
  }

  /**
   * Files and folders into the trash at once, with Undo that brings them back (a folder's files lose their Up Next tick
   * with the trash, and stay unticked).
   * @param {string[]} files @param {string[]} folders
   */
  async function trashMany(files, folders) {
    const list = state.list;
    if (!list || !guard()) return false;
    setList(withoutRows(list, [...files, ...folders]));
    const answer = await each("/api/library/trash", files, folders);
    if (!answer.ok) {
      setList(list);
      refuse(answer);
      return false;
    }
    const n = files.length + folders.length;
    undoToast("Moved to Trash", n > 1 ? `${n} items` : "", async () => {
      const back = await each("/api/library/restore", files, folders);
      if (!back.ok) refuse(back);
      await load();
    });
    void load(true);
    return true;
  }

  /**
   * Moves files and folders (all from the open folder) into `to`, with Undo that puts them back.
   * @param {string[]} files @param {string[]} folders @param {string | null} to @param {boolean} [quiet] an Undo's own move says nothing
   */
  async function moveTo(files, folders, to, quiet = false) {
    if (!guard()) return false;
    const from = state.folder;
    const answer = await each("/api/library/move", files, folders, { to });
    if (!answer.ok) {
      if (codeOf(answer) === "bad_request")
        say({
          title: "Can't Move Here",
          body: `A folder can't go inside itself, and folders go ${state.list?.limits.folderDepth ?? 8} levels deep.`,
          error: true,
        });
      else refuse(answer);
      void load(true);
      return false;
    }
    const n = files.length + folders.length;
    if (!quiet) undoToast("Moved", n > 1 ? `${n} items` : "", () => void moveTo(files, folders, from, true));
    await load();
    return true;
  }

  /**
   * The move picker: the folders, drilling in one level at a time, Move Here for the level shown, New Folder inside it.
   * The folders being moved, and what is inside them, cannot be chosen.
   * @param {string[]} files @param {string[]} folders @param {HTMLElement | null} opener
   */
  async function moveSheet(files, folders, opener) {
    const got = await read("/api/library/folders");
    if (!got.ok) return refuse(got);
    /** @type {{id: string, parentId: string | null, name: string}[]} */
    let tree = got.value.folders;
    const depthMax = state.list?.limits.folderDepth ?? 8;
    /** @param {string | null} id @returns {string[]} the folder and everything below it */
    const below = (id) =>
      id === null ? [] : [id, ...tree.filter((f) => f.parentId === id).flatMap((f) => below(f.id))];
    const frozen = new Set(folders.flatMap(below));
    /** @param {string} id @returns {number} the levels the folder and its subtree take */
    const height = (id) => 1 + Math.max(0, ...tree.filter((f) => f.parentId === id).map((f) => height(f.id)));
    const deepest = Math.max(0, ...folders.map(height));
    /** @param {string | null} id @returns {number} */
    const levels = (id) => (id === null ? 0 : 1 + levels(tree.find((f) => f.id === id)?.parentId ?? null));
    /** @type {string | null} */
    let at = null;

    const title = el("h2", { id: "move-title", tabindex: "-1" }, ["Move to Folder"]);
    const note = el("p", { class: "small lib-note" });
    const list = el("div", { class: "lib-menu" });
    const here = /** @type {HTMLButtonElement} */ (
      el("button", { class: "btn primary", type: "button" }, ["Move Here"])
    );
    const add = el("button", { class: "btn secondary", type: "button", "data-feature": "folder-new-in-picker" }, [
      "New Folder",
    ]);
    const dialog = await sheet(
      "move-title",
      [head(title), note, list, el("div", { class: "buttons" }, [add, here])],
      opener,
    );

    const draw = () => {
      const place = at === null ? null : tree.find((f) => f.id === at);
      note.textContent = place ? place.name : "Library";
      const tooDeep = levels(at) + deepest > depthMax;
      here.disabled = tooDeep;
      add.toggleAttribute("disabled", levels(at) >= depthMax);
      if (tooDeep) note.textContent += `. Folders go ${depthMax} levels deep.`;
      const rows = tree
        .filter((f) => f.parentId === at)
        .map((f) => {
          const row = el("button", { type: "button", ...(frozen.has(f.id) ? { disabled: "" } : {}) }, [
            glyph("folder"),
            f.name,
          ]);
          row.addEventListener("click", () => {
            at = f.id;
            draw();
          });
          return row;
        });
      if (at !== null) {
        const up = el("button", { type: "button" }, [glyph("arrow-up"), "Up One Level"]);
        up.addEventListener("click", () => {
          at = place?.parentId ?? null;
          draw();
        });
        rows.unshift(up);
      }
      list.replaceChildren(...rows);
    };
    here.addEventListener("click", () => {
      dialog.close();
      void moveTo(files, folders, at);
    });
    add.addEventListener("click", async () => {
      const made = await send("POST", "/api/library/folders", { name: "Untitled folder", parentId: at });
      if (!made.ok) return refuse(made);
      const again = await read("/api/library/folders");
      if (again.ok) tree = again.value.folders;
      draw();
    });
    draw();
  }

  /** The way out of a deep folder: Library and each folder above the open one. @param {HTMLElement} opener */
  function pathMenu(opener) {
    const steps = [{ id: null, name: "Library" }, ...(state.list?.path ?? [])];
    showMenu({
      opener,
      label: "Path",
      items: steps.map((step) => ({
        label: step.name,
        icon: partsOf(step.id === null ? "presentation" : "folder"),
        run: () => go(step.id),
      })),
    });
  }

  /** @type {HTMLElement | null} */
  let box = null;
  /** The name filter: a field over the list, narrowing the loaded folder as it is typed. */
  function filter() {
    if (!box) {
      const input = /** @type {HTMLInputElement} */ (
        el("input", {
          class: "field",
          type: "search",
          autocomplete: "off",
          "aria-label": "Filter This Folder",
          placeholder: "Filter This Folder",
          "data-feature": "folder-filter-field",
        })
      );
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let pause;
      input.addEventListener("input", () => {
        setFilter(input.value.trim().toLowerCase());
        // The count is said once typing pauses, never per key.
        clearTimeout(pause);
        pause = setTimeout(() => {
          if (!box) return;
          const n = els.fileList.querySelectorAll(":scope > li[data-id]").length;
          polite(n ? itemsWord(n) : NO_MATCH);
        }, FILTER_SAY_MS);
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Escape") clearFilter();
      });
      box = el("div", { class: "lib-filter" }, [input]);
      els.fileList.before(box);
    }
    box.querySelector("input")?.focus();
  }

  /** The filter ends (Escape, Clear Filter): the whole folder again, and focus back on Filter. */
  function clearFilter() {
    setFilter("");
    reset();
    byId("filter-open").focus();
  }

  /** The page left this folder: the filter field goes with its text. */
  function reset() {
    box?.remove();
    box = null;
  }

  // A filter that matches nothing says so, with the way out, instead of a blank list; Clear Filter is library/events.js's.
  paintHooks.none = () =>
    el("li", {}, [
      el("p", { class: "lib-first" }, [NO_MATCH]),
      el(
        "button",
        { class: "btn text lib-trash-link", id: "filter-clear", type: "button", "data-key": "filter-clear" },
        ["Clear Filter"],
      ),
    ]);

  return { create, renameFolder, trashMany, moveTo, moveSheet, pathMenu, filter, clearFilter, reset };
}
