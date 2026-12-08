// The file manager's dialogs, on core/choose.js: the shortcuts list, and the question a move asks of a name already taken.

import { choose } from "../core/choose.js";
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { W } from "../core/copy-library-writes.js";
import { cleanLink } from "../shared/links.js";
import { LIBRARY_ICONS } from "./icons.js";
import { shortcuts } from "./keys.js";

/** Add Link's question: the address, a refusal worded where it is no link. @returns {Promise<string | null>} null when canceled */
export async function askLink() {
  const answer = await choose({
    title: C.act.addLink,
    field: { value: "", label: C.act.addLink, check: (typed) => (cleanLink(typed) ? null : W.notALink) },
    buttons: [
      { value: "cancel", label: C.act.cancel },
      { value: "add", label: C.act.addLink, primary: true },
    ],
  });
  return answer.value === "add" ? (answer.text?.trim() ?? null) : null;
}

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
 * @param {{key: string, name: string, folder: boolean, merge: boolean}[]} list `folder`: it meets a folder of that name;
 *   `merge`: the incoming folder holds items that folder lacks
 * @param {string} where the destination's name
 * @returns {Promise<Map<string, string>>} each item's answer: "replace", "keep", "merge" or "cancel"
 */
export async function resolveClashes(list, where) {
  const answers = new Map();
  let all = "";
  for (const [i, c] of list.entries()) {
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
      mark: LIBRARY_ICONS["triangle-alert"],
      title: M.clash.title(c.name),
      line: c.merge ? M.clash.merge(where) : M.clash.replace(c.folder ? M.clash.folder : M.clash.file, where),
      buttons,
      ...(left > 1 ? { all: M.applyToAll(left) } : {}),
    });
    answers.set(c.key, answer.value);
    if (answer.all) all = answer.value;
  }
  return answers;
}
