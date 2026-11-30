// The folder tools (library.md section 2), fetched on the first New Folder, Filter, Path or Move: new and renamed
// folders, trashing and moving files and folders together, the move picker and the path menu. The page itself only draws
// folders and opens one; everything that changes one is here.
import { el } from "../core/ui.js";
import { withoutRows } from "./model.js";

/** The server takes at most this many ids a call (src/worker/routes/library.ts ITEMS_MAX). */
const PER_CALL = 90;

/** @param {any} page the page object library.js passes */
export function start(page) {
  const url = (/** @type {string} */ id) => `/api/library/folders/${encodeURIComponent(id)}`;

  /** @param {string[]} ids */
  const chunks = (ids) =>
    Array.from({ length: Math.ceil(ids.length / PER_CALL) }, (_, i) => ids.slice(i * PER_CALL, (i + 1) * PER_CALL));

  /** One call per PER_CALL ids; the first refusal stops the rest. @param {string} path @param {string[]} files @param {string[]} folders @param {object} [extra] */
  async function each(path, files, folders, extra = {}) {
    const parts = [
      ...chunks(files).map((part) => ({ files: part, folders: [] })),
      ...chunks(folders).map((part) => ({ files: [], folders: part })),
    ];
    for (const part of parts) {
      const answer = await page.send("POST", path, { ...part, ...extra });
      if (!answer.ok) return answer;
    }
    return { ok: true };
  }

  /** A new folder in the open one, then its name field, as iOS Files does. */
  async function create() {
    const list = page.list();
    if (!list || !page.guard()) return;
    const depth = list.limits.folderDepth;
    if ((list.path?.length ?? 0) >= depth)
      return page.say({ title: "Folders Are Full Here", body: `Folders go ${depth} levels deep.` });
    const made = await page.send("POST", "/api/library/folders", { name: "Untitled folder", parentId: page.folder });
    if (!made.ok) return page.refuse(made);
    await page.load();
    await page.openMenu(made.value.id, null, "rename");
  }

  /** @param {string} id @param {string} name @param {boolean} [quiet] an Undo's own rename says nothing */
  async function renameFolder(id, name, quiet = false) {
    if (!page.guard()) return;
    const was = page.list()?.folders?.find((/** @type {{id: string}} */ f) => f.id === id)?.name;
    const answer = await page.send("PATCH", url(id), { name });
    if (!answer.ok) return page.refuse(answer);
    if (!quiet && was) page.undoToast("Renamed", "", () => void renameFolder(id, was, true));
    await page.load(true);
  }

  /**
   * Files and folders into the trash at once, with Undo that brings them back (a folder's files lose their Up Next tick
   * with the trash, and stay unticked).
   * @param {string[]} files @param {string[]} folders
   */
  async function trashMany(files, folders) {
    const list = page.list();
    if (!list || !page.guard()) return false;
    page.setList(withoutRows(list, [...files, ...folders]));
    const answer = await each("/api/library/trash", files, folders);
    if (!answer.ok) {
      page.setList(list);
      page.refuse(answer);
      return false;
    }
    const n = files.length + folders.length;
    page.undoToast("Moved to Trash", n > 1 ? `${n} items` : "", async () => {
      const back = await each("/api/library/restore", files, folders);
      if (!back.ok) page.refuse(back);
      await page.load();
    });
    void page.load(true);
    return true;
  }

  /**
   * Moves files and folders (all from the open folder) into `to`, with Undo that puts them back.
   * @param {string[]} files @param {string[]} folders @param {string | null} to @param {boolean} [quiet] an Undo's own move says nothing
   */
  async function moveTo(files, folders, to, quiet = false) {
    if (!page.guard()) return false;
    const from = page.folder;
    const answer = await each("/api/library/move", files, folders, { to });
    if (!answer.ok) {
      if (answer.code === "bad_request")
        page.say({
          title: "Can't Move Here",
          body: `A folder can't go inside itself, and folders go ${page.list()?.limits.folderDepth ?? 8} levels deep.`,
          error: true,
        });
      else page.refuse(answer);
      void page.load(true);
      return false;
    }
    const n = files.length + folders.length;
    if (!quiet) page.undoToast("Moved", n > 1 ? `${n} items` : "", () => void moveTo(files, folders, from, true));
    await page.load();
    return true;
  }

  /**
   * The move picker: the folders, drilling in one level at a time, Move Here for the level shown, New Folder inside it.
   * The folders being moved, and what is inside them, cannot be chosen.
   * @param {string[]} files @param {string[]} folders @param {HTMLElement | null} opener
   */
  async function moveSheet(files, folders, opener) {
    const got = await page.net.call("GET", "/api/library/folders");
    if (!got.ok) return page.refuse(got);
    /** @type {{id: string, parentId: string | null, name: string}[]} */
    let tree = got.value.folders;
    const depthMax = page.list()?.limits.folderDepth ?? 8;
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
    const dialog = await page.sheet(
      "move-title",
      [
        el("div", { class: "lib-sheet-head" }, [title, page.closer()]),
        note,
        list,
        el("div", { class: "buttons" }, [add, here]),
      ],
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
            page.glyph("folder"),
            f.name,
          ]);
          row.addEventListener("click", () => {
            at = f.id;
            draw();
          });
          return row;
        });
      if (at !== null) {
        const up = el("button", { type: "button" }, [page.glyph("arrow-up"), "Up One Level"]);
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
      const made = await page.send("POST", "/api/library/folders", { name: "Untitled folder", parentId: at });
      if (!made.ok) return page.refuse(made);
      const again = await page.net.call("GET", "/api/library/folders");
      if (again.ok) tree = again.value.folders;
      draw();
    });
    draw();
  }

  /** The way out of a deep folder: Library and each folder above the open one. @param {HTMLElement} opener */
  async function pathMenu(opener) {
    const path = page.list()?.path ?? [];
    const steps = [{ id: null, name: "Library" }, ...path];
    const rows = steps.map((step, i) => {
      const here = i === steps.length - 1;
      const row = el("button", { type: "button", ...(here ? { "aria-current": "page" } : {}) }, [
        page.glyph(step.id === null ? "presentation" : "folder"),
        step.name,
      ]);
      row.addEventListener("click", () => {
        dialog.close();
        page.go(step.id);
      });
      return row;
    });
    const dialog = await page.sheet(
      "path-title",
      [
        el("div", { class: "lib-sheet-head" }, [
          el("h2", { id: "path-title", tabindex: "-1" }, ["Path"]),
          page.closer(),
        ]),
        el("div", { class: "lib-menu" }, rows),
      ],
      opener,
    );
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
      input.addEventListener("input", () => {
        page.filter = input.value.trim().toLowerCase();
      });
      input.addEventListener("keydown", (e) => {
        if (e.key !== "Escape") return;
        input.value = "";
        page.filter = "";
        reset();
      });
      box = el("div", { class: "lib-filter" }, [input]);
      page.els.fileList.before(box);
    }
    box.querySelector("input")?.focus();
  }

  /** The page left this folder: the filter field goes with its text. */
  function reset() {
    box?.remove();
    box = null;
  }

  return { create, renameFolder, trashMany, moveTo, moveSheet, pathMenu, filter, reset };
}
