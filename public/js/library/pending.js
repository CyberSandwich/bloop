// The commands a bar or a menu names whose work another region registers later: each shows, applies where it will apply,
// and does nothing yet. The region that takes one over registers it again (commands.js register), so nothing here is
// the last word; a command no region has taken over answers no key, a key it has would do nothing.
/** @import {State} from "./files-state.js" */
/** @import {Command} from "./commands.js" */
import { C } from "../core/copy-files-chrome.js";
import { M } from "../core/copy-files-menus.js";
import { didntLoad } from "../core/refusal.js";
import { toast } from "../core/toast.js";
import { commandById, perform, register } from "./commands.js";
import { need } from "./regions.js";

/** @param {string} id @param {string} label @param {Command["when"]} [when] @param {Command["keys"]} [keys] @returns {Command} */
const later = (id, label, when = () => true, keys = []) => ({ id, label, keys, when, run() {} });

/**
 * The region, or null after the toast that says it did not load.
 * @template {keyof import("./regions.js").Regions} K @param {K} name @param {string} thing Title Case
 */
export async function ready(name, thing) {
  const started = await need(name);
  if (!started) toast(didntLoad(thing));
  return started;
}

/**
 * A command whose region loads when it is first asked for (and is warmed on its intent): the region registers the real
 * command, which then answers the same ask. A region that does not register leaves it quiet, never looping.
 * @param {string} id @param {string} label @param {Command["when"]} when @param {Command["keys"]} keys @param {NonNullable<Command["part"]>} part
 * @returns {Command}
 */
function loads(id, label, when, keys, part) {
  /** @type {Command} */
  const stub = {
    id,
    label,
    keys,
    when,
    part,
    run: (arg, host) => void ready(part, label).then((m) => m && commandById(id) !== stub && perform(id, arg, host)),
  };
  return stub;
}

/** Files dropped from the computer, walked to their files, and the folder they were dropped in (null: the top). The upload takes `take` over when it is in. */
export const intake = { take: (/** @type {File[]} */ _files, /** @type {string | null} */ _to) => {} };

/** The row a menu points at, the focused row or the selection. @param {State} s @param {string | undefined} arg */
const target = (s, arg) => arg !== undefined || s.focus !== null || s.sel.size > 0;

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
    // The selection dropped on a folder (the id, or "root" for the top): moved, or with Alt copied.
    later("move-to", C.act.move, hasSel),
    later("copy-to", M.cmd.copy, hasSel),
    later("restore", C.act.restore, hasSel),
    later("delete-now", C.act.deleteNow, hasSel),
    later("empty-trash", C.act.emptyTrash, (s) => (s.tree?.trash.length ?? 0) > 0),
    later("rename", M.cmd.rename, onRow, [{ key: "Enter", only: "mac" }, { key: "F2" }]),
    loads(
      "info",
      M.cmd.info,
      target,
      [
        { key: "i", mod: true, only: "mac" },
        { key: "Enter", alt: true, only: "other" },
      ],
      "info",
    ),
    later("copy", M.cmd.copy, onRow, [{ key: "c", mod: true }]),
    later("paste", M.cmd.paste, onRow, [{ key: "v", mod: true }]),
    later("undo", M.cmd.undo, onRow, [{ key: "z", mod: true }]),
    loads("large", M.cmd.large, target, [{ key: " " }], "large"),
    // Everything but a file still uploading.
    loads(
      "download",
      M.cmd.download,
      (s, arg) => targets(s, arg).some((it) => it.status !== "uploading"),
      [{ key: "s", mod: true }],
      "download",
    ),
    later("retry", M.cmd.retry, failed),
    later("support", M.cmd.support, failed),
    // New Folder with Selection: two or more items of a folder's own list.
    later("folder-with", M.cmd.folderWith(0), (s) => s.sel.size > 1 && s.view === "files" && s.found === null),
  ].filter((c) => !commandById(c.id)),
);
