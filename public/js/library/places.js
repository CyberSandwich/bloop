// What is asked of a built tree (tree.js) only after the first paint, so it comes with what asks: where a place or an item
// stands, what is above it and what is inside it.
/** @import {Tree, View} from "./tree.js" */
import { PAGE } from "../core/place.js";
import { searching } from "./state.js";
import { onPage, placeOf } from "./tree.js";

/** Whether the view in front is a place of the public page. @param {{view: View["name"], space: "page" | null}} s */
export const atPage = (s) => s.view === "files" && s.space === PAGE;

/**
 * Where a new item goes: the folder named (`to`, "root" the top), else the one in view, the top from any other view.
 * @param {import("./state.js").State} s @param {string | undefined} [to] @returns {string | null}
 */
export const destOf = (s, to) =>
  to ? (to === "root" ? null : to) : s.view === "files" && !searching(s) ? placeOf(s) : null;

/** Whether a place has none above it. @param {string | null} id */
export const isTop = (id) => id === null || id === PAGE;

/** Whether `ids` going into `to` cross between All Files and the page: a drag of those copies. @param {Tree | null} tree @param {readonly string[]} ids @param {string | null} to */
export const crosses = (tree, ids, to) => ids.some((id) => onPage(tree, id) !== onPage(tree, to));

/** An item and everything inside it, at any depth: what a folder's tick covers. @param {Tree} tree @param {string} id @returns {string[]} */
export function closure(tree, id) {
  const ids = [id];
  for (let i = 0; i < ids.length; i++) for (const kid of tree.kids.get(ids[i] ?? null) ?? []) ids.push(kid.id);
  return ids;
}

/** The folders from the top down to `id`. @param {Tree | null} tree @param {string} id @returns {string[]} */
export function pathOf(tree, id) {
  /** @type {string[]} */
  const path = [];
  for (let at = tree?.byId.get(id); at; at = at.parent ? tree?.byId.get(at.parent) : undefined) path.unshift(at.id);
  return path;
}
