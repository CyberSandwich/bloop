// The list's next page of 200 (design-surfaces.md "Library"), fetched when the last row comes into view: only a library past
// 200 files ever loads this.
/** @import {List} from "./model.js" */
import { appendPage } from "./model.js";
import { setList } from "./row-view.js";
import { listUrl, read, state } from "./state.js";

export function start() {
  async function next() {
    const list = state.list;
    if (!list?.next) return;
    const answer = await read(listUrl(list.next));
    // Every write and every changed read replaces the list: a page asked for before that belongs to a list now gone,
    // and the next intersection asks again.
    if (!answer.ok || state.list !== list) return;
    state.pages++;
    setList(appendPage(list, /** @type {List} */ (answer.value)));
  }
  return { next };
}
