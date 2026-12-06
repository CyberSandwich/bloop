// The row menu (design-surfaces.md "Library"): Move Up and Down on an Up Next row, Rename, Download, Move to Trash; an upload's
// row holds only Cancel Upload and a disabled file only Move to Trash. From 640 it sits by its More button.
/** @import {Row} from "./model.js" */
import { el } from "../core/ui.js";
import { need } from "./lazy.js";
import { allRows, nameParts } from "./model.js";
import { load } from "./nav.js";
import { glyph } from "./row-view.js";
import { closer, sheet } from "./sheet.js";
import { state } from "./state.js";
import { download, moveBy, refuse, rename, send, trashFile } from "./writes.js";

export function start() {
  /** @param {string} glyphName @param {string} label @param {() => void} run @param {string} [cls] */
  const item = (glyphName, label, run, cls = "") => {
    const button = el("button", { type: "button", ...(cls ? { class: cls } : {}) }, [glyph(glyphName), label]);
    button.addEventListener("click", run);
    return button;
  };

  /** A file's row, or a folder as a row-shaped name (`folder` set): the menu is the same sheet for both. @param {string} id @returns {(Row & {folder?: boolean}) | null} */
  const find = (id) => {
    const list = state.list;
    if (!list) return null;
    const file = allRows(list).find((/** @type {Row} */ r) => r.id === id);
    const folder = list.folders?.find((/** @type {{id: string}} */ f) => f.id === id);
    return /** @type {(Row & {folder?: boolean}) | null} */ (
      file ?? (folder ? { ...folder, ext: "", folder: true } : null)
    );
  };
  const folders = () => need("folders");

  /** The file's name as the sheet's title, ellipsized in the middle so the extension stays. @param {string} name */
  const title = (name, folder = false) => {
    const [head, tail] = folder ? [name, ""] : nameParts(name);
    return el("h2", { id: "menu-title", tabindex: "-1", class: "row-name" }, [
      el("span", { class: "head" }, [head]),
      el("span", { class: "tail" }, [tail]),
    ]);
  };

  /** @param {string} id @param {HTMLElement | null} opener @param {"menu" | "rename"} [mode] */
  async function open(id, opener, mode = "menu") {
    const row = find(id);
    if (!row) return;
    const body = el("div", { class: "lib-menu" });
    const dialog = await sheet(
      "menu-title",
      [el("div", { class: "lib-sheet-head" }, [title(row.name, row.folder), closer()]), body],
      opener,
    );
    const close = () => dialog.close();

    /** The rows for the file as it is now; a move redraws them in place. */
    const fill = () => {
      const now = find(id);
      if (!now) return close();
      const order = state.list?.upNext ?? [];
      const at = order.indexOf(id);
      /** @type {HTMLElement[]} */
      const rows = [];
      if (now.upload !== undefined) {
        rows.push(
          item(
            "x",
            "Cancel Upload",
            async () => {
              close();
              const answer = await send("DELETE", `/api/uploads/${encodeURIComponent(now.upload ?? "")}`, {});
              if (!answer.ok) refuse(answer);
              void load(true);
            },
            "lib-danger",
          ),
        );
        return body.replaceChildren(...rows);
      }
      if (at >= 0 && !now.disabled) {
        if (at > 0) rows.push(item("arrow-up", "Move Up", () => void moveAndKeep(-1)));
        if (at < order.length - 1) rows.push(item("arrow-down", "Move Down", () => void moveAndKeep(1)));
      }
      if (!now.disabled) {
        rows.push(item("pencil", "Rename", () => renaming()));
        if (!now.folder)
          rows.push(
            item("download", "Download", () => {
              close();
              void download(id);
            }),
          );
        rows.push(
          item("folder-input", "Move to Folder", async () => {
            close();
            (await folders())?.moveSheet(now.folder ? [] : [id], now.folder ? [id] : [], opener);
          }),
        );
      }
      rows.push(
        item(
          "trash-2",
          "Move to Trash",
          () => {
            close();
            if (now.folder) void folders().then((/** @type {any} */ f) => f?.trashMany([], [id]));
            else void trashFile(id);
          },
          "lib-danger",
        ),
      );
      body.replaceChildren(...rows);
    };

    /** Moves the row and keeps the menu open, focus on the same action (or the first, at an end). @param {number} delta */
    const moveAndKeep = async (delta) => {
      const label = delta < 0 ? "Move Up" : "Move Down";
      const moving = moveBy(id, delta);
      fill();
      const buttons = [...body.querySelectorAll("button")];
      (buttons.find((b) => b.textContent === label) ?? buttons[0])?.focus();
      await moving;
    };

    /** The menu becomes the name field, the base selected without its extension (design-surfaces.md "Library"). */
    const renaming = () => {
      const now = find(id);
      if (!now) return close();
      const base = now.ext && now.name.endsWith(`.${now.ext}`) ? now.name.slice(0, -now.ext.length - 1) : now.name;
      const save = async (/** @type {string} */ name) =>
        now.folder ? (await folders())?.renameFolder(id, name) : rename(id, name);
      const field = /** @type {HTMLInputElement} */ (
        el("input", { class: "field", type: "text", maxlength: "200", "aria-label": "Name", autocomplete: "off" })
      );
      field.value = base;
      const saveButton = /** @type {HTMLButtonElement} */ (
        el("button", { class: "btn primary", type: "submit" }, ["Save"])
      );
      const form = el("form", { class: "lib-form" }, [field, saveButton]);
      const sync = () => {
        saveButton.disabled = field.value.trim() === "";
      };
      field.addEventListener("input", sync);
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const name = field.value.trim();
        if (!name) return;
        close();
        if (name !== base) await save(name);
      });
      body.replaceWith(form);
      sync();
      field.focus();
      field.select();
    };

    if (mode === "rename") renaming();
    else fill();
    // Measured once filled and at its anchored width: the empty sheet is shorter than the menu it will hold.
    anchor(dialog, opener);
  }

  /**
   * The menu opens beside its More button, inside the window. Only library-sheets.css acts on the class (where the
   * sheet is a popover, not the phone's bottom sheet), so the numbers it sets are inert elsewhere.
   * @param {HTMLDialogElement} dialog @param {HTMLElement | null} opener
   */
  function anchor(dialog, opener) {
    if (!opener) return;
    const at = opener.getBoundingClientRect();
    dialog.classList.add("is-anchored");
    const height = dialog.getBoundingClientRect().height;
    dialog.style.setProperty("--top", `${Math.max(12, Math.min(at.bottom + 4, innerHeight - height - 12))}px`);
    dialog.style.setProperty("--left", `${Math.max(12, Math.min(at.right - 320, innerWidth - 332))}px`);
  }

  return { open };
}
