// The list's next page of 200 (design-surfaces.md "Library"), fetched when the last row comes into view: only a library past
// 200 files ever loads this.
/** @import {List} from "./model.js" */
import { setList } from "./row-view.js";
import { net, state } from "./state.js";

export function start() {
  async function next() {
    const list = state.list;
    if (!list?.next) return;
    const answer = await net.call(
      "GET",
      `/api/library?sort=${state.sort}${state.reverse ? "&reverse=1" : ""}&cursor=${encodeURIComponent(list.next)}${state.folder ? `&folder=${encodeURIComponent(state.folder)}` : ""}`,
    );
    // Every write and every changed read replaces the list: a page asked for before that belongs to a list now gone,
    // and the next intersection asks again.
    if (!answer.ok || state.list !== list) return;
    const have = new Set(list.files.map((/** @type {{id: string}} */ f) => f.id));
    const got = /** @type {List} */ (answer.value);
    setList({ ...list, files: [...list.files, ...got.files.filter((f) => !have.has(f.id))], next: got.next });
  }
  return { next };
}
