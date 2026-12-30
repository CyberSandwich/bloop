// The page being arranged on /page and every change to it: one at a time, each answer what is then drawn; an order is drawn
// first and sent once the last move has come to rest. What draws it registers here (page.js).
/** @import {ItemView, Opens, PageView} from "./parts.js" */
import { call, change, itemsOf } from "./parts.js";

/** An item on its way is asked about again after this long, then less and less often. */
const AGAIN_MS = 4_000;
const AGAIN_MAX_MS = 15 * AGAIN_MS;

/** The page as the server last gave it. @type {PageView} */
export let page;
/** @type {Opens | null} */
export let opens = null;

/** @type {{draw: (focus?: string) => void, refresh: () => void}} */
let hooks;

export const listed = () => itemsOf(page);
/** @param {string} id */
export const under = (id) => page.sections.find((s) => s.items.some((i) => i.id === id));
export const ref = (/** @type {string} */ id) => encodeURIComponent(id);

/**
 * Reads the page and draws it.
 * @param {typeof hooks} drawing `draw`: all of it, then the focus to an item's or a heading's menu button, "" to the title;
 *   `refresh`: what visitors see has changed
 */
export async function start(drawing) {
  hooks = drawing;
  const [res, counts] = await Promise.all([call("GET", "/api/page"), call("GET", "/api/page/opens")]);
  if (counts.ok) opens = counts.value;
  if (res.ok) take(res.value);
  return res;
}

/** One change at a time, in the order they were made: an answer is the whole page, and an older one never comes last. */
let turn = Promise.resolve();
let writes = 0;
/** @template R @param {() => Promise<R>} work @returns {Promise<R>} */
export function next(work) {
  writes++;
  const done = turn.then(work);
  turn = done.then(
    () => {},
    () => {},
  );
  return done;
}

/** The page as it now is. @param {PageView} now @param {string} [focus] an item's or a heading's id, whose menu button takes the focus */
function take(now, focus) {
  const same = page && JSON.stringify(now) === JSON.stringify(page);
  page = now;
  if (!same || focus !== undefined) hooks.draw(focus);
  if (!same) hooks.refresh();
  watch();
}

/** Reads the page again: a change was refused, or something is still on its way. */
export async function read() {
  const at = writes;
  const res = await call("GET", "/api/page");
  // A change was made meanwhile: its own answer is newer.
  if (res.ok && at === writes && !busy()) take(res.value);
  else watch();
}

/** One write that answers with the page. @param {() => Promise<PageView | null>} send @param {string} [focus] */
export const write = (send, focus) =>
  next(async () => {
    const now = await send();
    if (now) take(now, focus);
    return now !== null;
  }).then((ok) => (ok ? true : read().then(() => false)));

/** @param {any} body @returns {Promise<boolean>} */
export const setPage = (body) => write(() => change("PATCH", "/api/page", body));

/** One write on an item, which answers with the item; the rest of the page can have changed with it. @param {string} id @param {() => Promise<ItemView | null>} send */
const writeItem = (id, send) =>
  next(async () => {
    const now = await send();
    if (now)
      take(
        { ...page, sections: page.sections.map((s) => ({ ...s, items: s.items.map((i) => (i.id === id ? now : i)) })) },
        id,
      );
    return now;
  }).then(async (now) => {
    await read();
    return now;
  });
/** @param {ItemView} item @param {any} body */
export const patch = (item, body) => writeItem(item.id, () => change("PATCH", `/api/page/items/${ref(item.id)}`, body));

let moves = 0;
/** What was moved here, drawn at once; the order is sent once the last move has come to rest. @param {string} focus */
function moved(focus) {
  hooks.draw(focus);
  const mine = ++moves;
  const sections = page.sections.map((s) => ({ id: s.id, items: s.items.map((i) => i.id) }));
  void next(async () => {
    if (mine !== moves) return;
    const now = await change("PUT", "/api/page/order", { sections });
    if (!now) return void read();
    // It was drawn when it was moved: only what visitors see is new.
    hooks.refresh();
    if (mine === moves) take(now);
  });
}

/** The row in the hand. @type {string | null} */
export let held = null;
/** @param {string | null} id */
export const hold = (id) => {
  held = id;
};
/** Whether a sheet or a menu stands over the page, or a row is in the hand: nothing is drawn under it. */
export const busy = () => held !== null || document.querySelector("dialog[open], .fm-menu") !== null;

let again = 0;
let wait = AGAIN_MS;
let waiting = "";
/** An item changes without the page asking: it is read again while one is on its way. */
function watch() {
  clearTimeout(again);
  const late = listed().filter((i) => ["checking", "updating", "trying"].includes(i.state) || i.textState === "making");
  const now = late.map((i) => `${i.id}${i.state}${i.textState}`).join();
  if (now !== waiting) wait = AGAIN_MS;
  waiting = now;
  if (late.length === 0) return;
  again = window.setTimeout(() => {
    wait = Math.min(wait * 1.5, AGAIN_MAX_MS);
    if (document.hidden || busy()) watch();
    else void read();
  }, wait);
}

/** Moves an item to a place under a heading. @param {string} id @param {string | null} section @param {number} at the place once it has left its own */
export function put(id, section, at) {
  const it = listed().find((i) => i.id === id);
  if (!it) return;
  page = {
    ...page,
    sections: page.sections.map((s) => {
      const items = s.items.filter((i) => i.id !== id);
      if (s.id === section) items.splice(at, 0, it);
      return { ...s, items };
    }),
  };
  moved(id);
}

/** Moves a heading with what stands under it. @param {PageView["sections"][number]} s @param {number} by */
export function shift(s, by) {
  const at = page.sections.findIndex((x) => x.id === s.id);
  const sections = page.sections.filter((x) => x.id !== s.id);
  sections.splice(at + by, 0, s);
  page = { ...page, sections };
  moved(s.id ?? "");
}

/** The page after a change made outside `write`, which an answer still under way must not undo. @param {PageView} now @param {string} [focus] */
export function given(now, focus) {
  writes++;
  take(now, focus);
}
