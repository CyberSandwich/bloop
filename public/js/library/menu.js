// The row menu (design-surfaces.md "Library"): Move Up and Down on an Up Next row, Rename, Download, Move to Trash; an upload's
// row holds only Cancel Upload and a disabled file only Move to Trash. core/menu.js places it by its More button.
/** @import {MenuItem} from "../core/menu.js" */
/** @import {Row} from "./model.js" */
import { ask } from "../core/ask.js";
import { T } from "../core/copy-library.js";
import { openMenu } from "../core/menu.js";
import { need } from "./lazy.js";
import { allRows, findRow } from "./model.js";
import { load } from "./nav.js";
import { paintHooks, partsOf } from "./row-view.js";
import { state } from "./state.js";
import { download, moveBy, refuse, rename, send, trashFile } from "./writes.js";

export function start() {
  /** @param {string} glyphName @param {string} label @param {() => void} run @param {boolean} [danger] @returns {MenuItem} */
  const item = (glyphName, label, run, danger = false) => ({ icon: partsOf(glyphName), label, run, danger });

  /** A file's row, or a folder as a row-shaped name (`isFolder` set; a file's own `folder` is its folder's name): the menu is the same for both. @param {string} id @returns {(Row & {isFolder?: boolean}) | null} */
  const find = (id) => {
    const list = state.list;
    if (!list) return null;
    const file = findRow(list, id) ?? paintHooks.rowsOf(allRows(list)).find((r) => r.id === id);
    const folder = list.folders?.find((/** @type {{id: string}} */ f) => f.id === id);
    return /** @type {(Row & {isFolder?: boolean}) | null} */ (
      file ?? (folder ? { ...folder, ext: "", isFolder: true } : null)
    );
  };
  const folders = () => need("folders");

  /** The name in a question, the base selected without its extension (design-surfaces.md "Library"). @param {string} id */
  async function renaming(id) {
    const now = find(id);
    if (!now) return;
    const base = now.ext && now.name.endsWith(`.${now.ext}`) ? now.name.slice(0, -now.ext.length - 1) : now.name;
    const name = await ask({ title: T.rename, action: "Save", field: { label: "Name", value: base, max: 200 } });
    if (!name || name === base) return;
    if (now.isFolder) await (await folders())?.renameFolder(id, name);
    else await rename(id, name);
  }

  /** @param {string} id @param {HTMLElement | null} opener @param {"menu" | "rename"} [mode] */
  async function open(id, opener, mode = "menu") {
    const now = find(id);
    if (!now) return;
    if (mode === "rename") return renaming(id);
    if (!opener) return;
    /** @type {MenuItem[]} */
    const items = [];
    if (now.upload !== undefined) {
      items.push(
        item(
          "x",
          "Cancel Upload",
          async () => {
            // A file this page is still sending stops in the engine, which purges it; one this page holds no file
            // for (paused since a reload) is the server's alone.
            if (await (await need("intake"))?.cancel(now)) return;
            const answer = await send("DELETE", `/api/uploads/${encodeURIComponent(now.upload ?? "")}`, {});
            if (!answer.ok) refuse(answer);
            void load(true);
          },
          true,
        ),
      );
      return void openMenu({ opener, label: now.name, items });
    }
    const order = state.list?.upNext ?? [];
    const at = order.indexOf(id);
    if (at >= 0 && !now.disabled) {
      if (at > 0) items.push(item("arrow-up", "Move Up", () => void moveBy(id, -1)));
      if (at < order.length - 1) items.push(item("arrow-down", "Move Down", () => void moveBy(id, 1)));
    }
    if (!now.disabled) {
      items.push(item("pencil", T.rename, () => void renaming(id)));
      if (!now.isFolder) items.push(item("download", T.download, () => void download(id)));
      items.push(
        item("folder-input", "Move to Folder", async () => {
          (await folders())?.moveSheet(now.isFolder ? [] : [id], now.isFolder ? [id] : [], opener);
        }),
      );
    }
    items.push(
      item(
        "trash-2",
        "Move to Trash",
        () => {
          if (now.isFolder) void folders().then((f) => f?.trashMany([], [id]));
          else void trashFile(id);
        },
        true,
      ),
    );
    openMenu({ opener, label: now.name, items });
  }

  return { open };
}
