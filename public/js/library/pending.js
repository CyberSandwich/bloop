// The commands a bar or a menu names whose work another region registers later: each shows, applies where it will apply,
// and does nothing yet. The region that takes one over registers it again (commands.js register), so nothing here is
// the last word; a command no region has taken over answers no key, a key it has would do nothing.
/** @import {State} from "./files-state.js" */
/** @import {Command} from "./commands.js" */
import { C } from "../core/copy-files-chrome.js";
import { M } from "../core/copy-files-menus.js";
import { commandById, register } from "./commands.js";

/** @param {string} id @param {string} label @param {Command["when"]} [when] @param {Command["keys"]} [keys] @returns {Command} */
const later = (id, label, when = () => true, keys = []) => ({ id, label, keys, when, run() {} });

/** Applies to the row a menu points at, else the selection. @param {State} s @param {string | undefined} arg */
const hasSel = (s, arg) => arg !== undefined || s.sel.size > 0;
/** Applies to a row pointed at, never to a key. @param {State} _s @param {string | undefined} arg */
const onRow = (_s, arg) => arg !== undefined;

/** The items a command acts on: the one it points at, else the selection. @param {State} s @param {string | undefined} arg */
const targets = (s, arg) => (arg ? [arg] : [...s.sel]).flatMap((id) => s.tree?.byId.get(id) ?? []);
const failed = (/** @type {State} */ s, /** @type {string | undefined} */ arg) =>
  targets(s, arg).every((it) => it.status === "failed");

register(
  [
    later("new-folder", C.act.newFolder, undefined, [{ key: "n", shift: true }]),
    later("add-link", C.act.addLink),
    later("upload", C.act.upload),
    later("trash", C.act.trash, hasSel, [
      { key: "Backspace", mod: true, only: "mac" },
      { key: "Delete", only: "other" },
    ]),
    later("move", C.act.move, hasSel),
    later("restore", C.act.restore, hasSel),
    later("delete-now", C.act.deleteNow, hasSel),
    later("empty-trash", C.act.emptyTrash, (s) => (s.tree?.trash.length ?? 0) > 0),
    later("rename", M.cmd.rename, onRow, [{ key: "Enter", only: "mac" }, { key: "F2" }]),
    later("info", M.cmd.info, onRow, [
      { key: "i", mod: true, only: "mac" },
      { key: "Enter", alt: true, only: "other" },
    ]),
    later("copy", M.cmd.copy, onRow, [{ key: "c", mod: true }]),
    later("paste", M.cmd.paste, onRow, [{ key: "v", mod: true }]),
    later("undo", M.cmd.undo, onRow, [{ key: "z", mod: true }]),
    later("large", M.cmd.large, onRow, [{ key: " " }]),
    // Everything but a file still uploading.
    later("download", M.cmd.download, (s, arg) => targets(s, arg).some((it) => it.status !== "uploading"), [
      { key: "s", mod: true },
    ]),
    later("retry", M.cmd.retry, failed),
    later("support", M.cmd.support, failed),
    // New Folder with Selection: two or more items of a folder's own list.
    later("folder-with", M.cmd.folderWith(0), (s) => s.sel.size > 1 && s.view === "files" && s.found === null),
  ].filter((c) => !commandById(c.id)),
);
