// The Information rows of an item, for the pane and the info sheet: its identity, then what it holds, then its file facts
// and dates. A row with nothing to say is left out, never shown as "--". What the file itself says (camera, author, page
// size) joins them once the server reads it (S6).
/** @import {Item, Tree} from "./tree.js" */

import { F } from "../core/copy-files.js";
import { C } from "../core/copy-files-chrome.js";
import { V } from "../core/copy-files-pane.js";
import { sizeLabel } from "../shared/units.js";
import { whenOf } from "./when.js";

/** @param {string} label @param {string} value @returns {[string, string][]} */
const row = (label, value) => (value ? [[label, value]] : []);

/** What a folder weighs: every file below it. @param {Tree} tree @param {Item} it @returns {number} */
export const bytesOf = (tree, it) =>
  it.isFolder ? (tree.kids.get(it.id) ?? []).reduce((n, kid) => n + bytesOf(tree, kid), 0) : it.bytes;

/** "3 Presentations, 1 Image": a folder's own items by type, most first. @param {Tree} tree @param {Item} it */
function contentsOf(tree, it) {
  /** @type {Map<string, number>} */
  const n = new Map();
  for (const kid of tree.kids.get(it.id) ?? []) {
    const name = kid.isFolder
      ? `${F.folder}s`
      : (C.group[/** @type {keyof typeof C.group} */ (kid.group)] ?? kid.group);
    n.set(name, (n.get(name) ?? 0) + 1);
  }
  return [...n]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => `${count} ${count === 1 ? name.replace(/s$/, "") : name}`)
    .join(", ");
}

/**
 * @param {Tree} tree @param {Item} it @param {number} now
 * @returns {[label: string, value: string][]}
 */
export function infoRows(tree, it, now) {
  const where = it.parent === null ? F.rootName : (tree.byId.get(it.parent)?.name ?? "");
  const facts = [
    ...row(F.col.size, sizeLabel(bytesOf(tree, it))),
    ...row(V.row.where, where),
    ...(it.mod ? row(F.col.mod, whenOf(it.mod, now)) : []),
    ...(it.created ? row(F.col.created, whenOf(it.created, now)) : []),
    ...(it.days ? row(F.col.days, F.days(it.days)) : []),
  ];
  if (it.isFolder)
    return [
      ...row(F.col.kind, F.folder),
      ...row(V.row.items, String(it.count)),
      ...row(V.row.contents, contentsOf(tree, it)),
      ...facts,
    ];
  // Text and spreadsheets are read, not shown on a screen: no Last Presented.
  const deck = it.group === "presentations";
  const presented = deck || (it.group === "documents" && !/^(txt|md)$/.test(it.ext));
  const pages = deck || it.group === "documents" ? String(it.pages || "") : "";
  return [
    ...row(F.col.kind, it.label),
    ...row(deck ? F.col.slides : V.row.pages, pages),
    ...facts,
    ...(presented ? row(F.col.presented, whenOf(it.shownAt, now)) : []),
  ];
}
