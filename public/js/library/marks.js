// What Preselect for Approval's marks cover. A folder's mark is kept as the folder's alone and holds for everything in it, so
// what is added to it later is marked too; one thing taken out of a marked folder leaves the rest marked one by one.
/** @import {Item, Tree} from "./tree.js" */

import { closure, pathOf } from "./places.js";
import { marked } from "./state.js";

/** What the approve list can offer, now or once it is prepared: anything out of Trash. @param {Item | undefined} it */
export const offered = (it) => !!it && it.days === 0 && it.status !== "failed" && it.status !== "uploading";

/** Every item the marks hold for: the marked ones and all inside them. @param {Tree | null} tree @param {Iterable<string>} marks @returns {Set<string>} */
export const covered = (tree, marks) =>
  new Set(tree ? [...marks].flatMap((id) => closure(tree, id)).filter((id) => offered(tree.byId.get(id))) : []);
marked.covered = covered;

/** The marks with `ids` marked too; a folder's mark takes the place of those inside it. @param {Tree} tree @param {Iterable<string>} marks @param {readonly string[]} ids */
export function withMarks(tree, marks, ids) {
  // A marked item gone since (deleted, in Trash) gives up its place.
  const next = new Set([...marks].filter((id) => offered(tree.byId.get(id))));
  for (const id of ids) {
    if (pathOf(tree, id).some((at) => next.has(at))) continue;
    for (const inside of closure(tree, id)) next.delete(inside);
    next.add(id);
  }
  return next;
}

/** The marks with none on `ids` nor on anything inside them. @param {Tree} tree @param {Iterable<string>} marks @param {readonly string[]} ids */
export function withoutMarks(tree, marks, ids) {
  const next = new Set(marks);
  for (const id of ids) {
    const path = pathOf(tree, id);
    const from = path.findIndex((at) => next.has(at));
    // Under a marked folder: each folder on the way down hands its mark to what else it holds.
    for (let i = from; i >= 0 && i < path.length - 1; i++) {
      next.delete(path[i] ?? "");
      for (const kid of tree.kids.get(path[i] ?? null) ?? []) if (offered(kid)) next.add(kid.id);
      next.delete(path[i + 1] ?? "");
    }
    for (const inside of closure(tree, id)) next.delete(inside);
  }
  return next;
}
