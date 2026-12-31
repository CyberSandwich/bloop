// What an End would lose: the games of this session that changed since they were last saved, what End's question says of
// them, and Save and End. Loaded with that question (phone/actions.js). The server says when a game last changed; which
// change a file holds is remembered here, by the tab that saved it.
/** @import {PhoneView} from "../../../src/shared/protocol.ts" */
/** @import {PhonePage} from "../types.js" */
import { MODULES } from "../modules/index.js";
import { staged } from "../shared/stage.js";
import { sessionStore } from "./store.js";

/** One that takes longer has not worked: the owner decides again, over a session that runs on. */
export const SAVE_MS = 15_000;
/** End's question waits this long for what is typed in the module on show; then it names that module instead. */
const SETTLE_MS = 300;
export const SAVE_AND_END = "Save and End";

/** What answers a game as its file's text. @param {string} item */
const pathOf = (item) => `/api/control/module/file?item=${encodeURIComponent(item)}`;
/** @param {string} path */
const keyOf = (path) => `bloop.saved.${path}`;

/** A Save has landed that holds the game as it was at `changed`. @param {string} path @param {number | undefined} changed */
export const landed = (path, changed) => void (changed && sessionStore().set(keyOf(path), String(changed)));

/** What is typed in the module on show goes to its game. False: refused, or not heard in time. @param {Pick<PhonePage, "settle">} c */
export const settled = async ({ settle }, ms = SETTLE_MS) =>
  !settle || !!(await Promise.race([settle(), new Promise((late) => setTimeout(late, ms, false))]));

/** The item whose controls are open on this phone. @param {PhoneView | null} view */
const onShow = (view) => staged(view?.items ?? [], view?.shown);
/** The module on show, which kept back what is typed in it. @param {PhoneView | null} view */
export function heldBack(view) {
  const item = onShow(view);
  return item?.kind === "module" ? item.title : "";
}

/** @param {PhoneView | null} view @param {boolean} [typed] */
const unsaved = (view, typed = false) =>
  (view?.items ?? []).flatMap((item) => {
    if (item.kind !== "module" || !(Object.hasOwn(MODULES, item.module) && MODULES[item.module]?.keeps)) return [];
    const at = view?.changed?.[item.id];
    const lost = (typed && item === onShow(view)) || (at && String(at) !== sessionStore().get(keyOf(pathOf(item.id))));
    return lost ? [item] : [];
  });

/**
 * What the question says and offers beside End Session; nothing when no game would be lost. @param {PhoneView | null} view
 * @param {boolean} [typed] the module on show holds words that its game has not got
 */
export function offer(view, typed) {
  const titles = unsaved(view, typed).map(({ title }) => title);
  if (!titles.length) return {};
  const names = new Intl.ListFormat("en").format(titles);
  return { line: `${names} ${titles.length > 1 ? "aren't" : "isn't"} saved`, other: SAVE_AND_END };
}

/** Save, under More and at the end: one address, so that End knows what is saved. @param {{id: string, title: string}} item @param {string | null} pid */
export const save = ({ id, title }, pid) => import("./save-game.js").then((m) => m.saveGame(pathOf(id), title, pid));

/** Saves them one after the other. @param {PhoneView | null} view @param {string | null} pid @returns {Promise<string | null>} the title of the first that was not saved */
export async function saveAll(view, pid) {
  for (const item of unsaved(view)) {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const late = new Promise((done) => {
      timer = setTimeout(done, SAVE_MS, null);
    });
    const done = await Promise.race([save(item, pid).catch(() => null), late]);
    clearTimeout(timer);
    if (!done) return item.title;
  }
  return null;
}
