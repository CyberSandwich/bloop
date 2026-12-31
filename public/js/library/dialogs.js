// The file manager's dialogs, on core/choose.js: the shortcuts list, and the question a move asks of a name already taken.

import { choose } from "../core/choose.js";
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { ICONS } from "../core/icons.js";
import { shortcuts } from "./keys.js";

/** The shortcuts list, from the commands table; a second press of its key finds it open. */
export function helpDialog() {
  if (document.querySelector("dialog.fm-dialog.is-list")) return Promise.resolve();
  return choose({
    title: C.help.title,
    list: shortcuts(),
    buttons: [{ value: "ok", label: C.act.done, primary: true }],
  }).then(() => undefined);
}

/**
 * Asks, for each item whose name the destination already holds, what to do: Replace, Keep Both, or Merge where the incoming
 * folder holds items the folder it meets lacks (Finder). One "Apply to All" answers those left.
 * @param {{key: string, name: string, folder: boolean, merge: boolean, shown: string}[]} list `folder`: it meets a folder of
 *   that name; `merge`: the incoming folder holds items that folder lacks; `shown`: what it meets (file, link or folder)
 *   where visitors have that, "" where not. Those are asked first, so no "Apply to All" replaces one unsaid
 * @param {string} where the destination's name
 * @returns {Promise<Map<string, string>>} each item's answer: "replace", "keep", "merge" or "cancel"
 */
export async function resolveClashes(list, where) {
  const answers = new Map();
  let all = "";
  const asked = [...list.filter((c) => c.shown), ...list.filter((c) => !c.shown)];
  for (const [i, c] of asked.entries()) {
    if (all) {
      answers.set(c.key, all);
      continue;
    }
    const left = list.length - i;
    const replace = { value: "replace", label: M.clash.replaceBtn, rose: true };
    const cancel = { value: "cancel", label: C.act.cancel };
    // The dangerous one left, Cancel, the safe primary right.
    const buttons = c.merge
      ? [replace, cancel, { value: "merge", label: M.clash.mergeBtn, primary: true }]
      : c.folder
        ? [cancel, replace]
        : [replace, cancel, { value: "keep", label: M.clash.keepBtn, primary: true }];
    const answer = await choose({
      tone: "warn",
      mark: ICONS["triangle-alert"],
      title: M.clash.title(c.name),
      line:
        (c.merge ? M.clash.merge(where) : M.clash.replace(c.folder ? M.clash.folder : M.clash.file, where)) +
        (M.clash.public[c.shown] ?? ""),
      buttons,
      ...(left > 1 ? { all: M.applyToAll(left) } : {}),
    });
    answers.set(c.key, answer.value);
    if (answer.all) all = answer.value;
  }
  return answers;
}
