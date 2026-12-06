// /library's state: the list and how it is viewed, which every page module reads and sets here. Nothing touches the
// page at import (intake.js is unit-tested without a DOM): `init` binds the elements, the URL and storage at boot.
/** @import {List} from "./model.js" */
import { createApi } from "../core/api.js";
import { sessionStore } from "../core/store.js";
import { byId } from "../core/ui.js";
import { cached, findRow } from "./model.js";

export const CACHE = "bloop.library";
export const CACHE_TAG = "bloop.library.etag";
const SORT_KEY = "bloop.library.sort";
const SORTS = ["updated", "name", "size", "kind"];
/** A read gives up after this and counts as offline; a write waits, since it may have landed. */
const READ_MS = 15_000;

export const api = createApi();
/** One read of the library's API. @param {string} url @param {Record<string, string>} [headers] */
export const read = (url, headers) => api.call("GET", url, { headers, timeout: READ_MS });
/**
 * What a refusal means: the server's own code (the library's are not all in shared/errors.js), else the transport's
 * (offline, network_blocked). @param {{error?: string, code?: unknown}} answer
 */
export const codeOf = (answer) => (typeof answer.code === "string" ? answer.code : (answer.error ?? ""));
export const store = sessionStore();
/** @type {Storage | null} */
let prefs = null;
/** @type {BroadcastChannel | null} */
let channel = null;

const find = () => ({
  body: document.body,
  admin: byId("b-admin"),
  title: byId("title"),
  quota: byId("quota"),
  bar: byId("bar"),
  used: byId("bar-used"),
  reserved: byId("bar-reserved"),
  note: byId("note"),
  card: byId("card"),
  cardTitle: byId("card-title"),
  cardLine: byId("card-line"),
  cardAction: /** @type {HTMLButtonElement} */ (byId("card-action")),
  empty: byId("empty"),
  emptyTitle: byId("empty-title"),
  emptyLine: byId("empty-line"),
  pathButton: byId("path"),
  crumbs: byId("crumbs"),
  upList: byId("up-list"),
  first: byId("first"),
  clear: byId("clear"),
  fileList: byId("file-list"),
  trashLink: byId("trash-link"),
  trashView: byId("trash-view"),
  back: byId("back"),
  emptyTrash: byId("empty-trash"),
  panel: byId("panel"),
  sample: byId("sample"),
  add: byId("add"),
  present: /** @type {HTMLButtonElement} */ (byId("present")),
  presentCard: /** @type {HTMLButtonElement} */ (byId("present-card")),
  polite: byId("polite"),
  pick: /** @type {HTMLInputElement} */ (byId("pick")),
  pickDir: /** @type {HTMLInputElement} */ (byId("pick-dir")),
  addFolder: byId("add-folder"),
});
/** @typedef {ReturnType<typeof find>} Els */
/** The page's own elements, bound by `init`. */
export const els = /** @type {Els} */ ({});

/** @typedef {"files" | "trash"} View */
/** @type {View} */
let view = "files";
let sort = "updated";
let reverse = false;

export const state = {
  /** The list as painted: the cached copy, then each read and write; null while nothing is known. */
  list: /** @type {List | null} */ (null),
  /** The ETag of `list` as read; a write changes the list in place, so it clears this and the next read asks plain. */
  etag: /** @type {string | null} */ (null),
  /** Known from a failed request: writes are refused up front, and nothing queues. */
  offline: false,
  /** Moved by every list read and by each write's start and end: a read that sees it move was overtaken, and is dropped. */
  generation: 0,
  /** The open folder: `/library?f=<id>`, so Back, reload and a shared link land in it; null is the root. */
  folder: /** @type {string | null} */ (null),
  /** How many pages of the list are loaded: a refresh reads as many again, so rows `more` brought in stay. */
  pages: 1,
  /** The name filter's text (library/folders.js sets it); rows and folders show only the names that hold it. */
  filter: "",
  get view() {
    return view;
  },
  get sort() {
    return sort;
  },
  /** The sort turned over: choosing the same sort twice flips it, as a Finder column header does. */
  get reverse() {
    return reverse;
  },
};

/**
 * The calls that run against the import order: a write's refusal refetches (nav.js `load`), and a repaint rechecks the
 * live updates (nav.js `watch`). library.js points them at nav.js at boot.
 */
export const hooks = {
  load: /** @type {(quiet?: boolean) => Promise<void>} */ (async () => {}),
  watch: /** @type {() => void} */ (() => {}),
};

export function init() {
  Object.assign(els, find());
  try {
    prefs = globalThis.localStorage;
  } catch {
    prefs = null;
  }
  state.folder = folderOf();
  state.list = cached(store.get(CACHE), state.folder);
  state.etag = state.list ? store.get(CACHE_TAG) : null;
  sort = prefs?.getItem(SORT_KEY) ?? "updated";
  if (!SORTS.includes(sort)) sort = "updated";
  reverse = prefs?.getItem(`${SORT_KEY}.reverse`) === "1";
  if ("BroadcastChannel" in globalThis) channel = new BroadcastChannel("bloop-library");
}

/** @param {View} v */
export function setView(v) {
  view = v;
  els.body.classList.toggle("is-trash", v === "trash");
}

/** The same sort chosen again turns over; another sort starts from its own first direction. @param {string} v */
export function chooseSort(v) {
  reverse = v === sort && !reverse;
  sort = v;
  prefs?.setItem(SORT_KEY, v);
  prefs?.setItem(`${SORT_KEY}.reverse`, reverse ? "1" : "0");
}

/**
 * The list's read for the open folder in the sort in force, from `cursor` (a later page) or the top.
 * @param {string | null} [cursor]
 */
export const listUrl = (cursor = null) =>
  `/api/library?sort=${sort}${reverse ? "&reverse=1" : ""}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}${state.folder ? `&folder=${encodeURIComponent(state.folder)}` : ""}`;

/** Whether a click picks a row instead of opening it (a desk), as library.css draws it: never a media query here. */
export const clickSelects = () => getComputedStyle(els.body).getPropertyValue("--click-selects").trim() === "1";

export const folderOf = () => new URLSearchParams(location.search).get("f");
export const fileRow = (/** @type {string} */ id) => (state.list ? findRow(state.list, id) : null);
export const path = (/** @type {string} */ id) => `/api/library/${encodeURIComponent(id)}`;

/** Another tab is told the library changed. */
export const broadcast = () => channel?.postMessage("changed");
/** @param {() => void} run what this tab does when another one changed the library */
export function onBroadcast(run) {
  if (channel) channel.onmessage = run;
}
