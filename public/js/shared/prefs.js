// The library's account preferences: the one shape the page sends and the Worker stores (LIB-17). Strict, so a stored
// value is never larger or odder than what a page could have written.

/** Most pinned items, and longest id. */
const PINS_MAX = 100;
const ID_MAX = 64;
/** Preselected marks have no limit a person meets; this only bounds what is stored (a folder is one mark). */
const PRESELECTED_MAX = 1000;
/** The longest save in bytes: every mark at the longest id, and room for the rest. */
export const PREFS_BYTES = 80 * 1024;

/** The sidebar's types (`formats.group`, and "links"), in the order a new account lists them: what bloop is for first. */
export const TYPES = ["presentations", "modules", "links", "images", "videos", "documents", "spreadsheets", "other"];

const COLUMNS = ["mod", "size", "kind", "created", "presented", "slides"];
const SORTS = {
  sort: ["name", "size", "kind", "slides", "mod", "created", "presented"],
  trashSort: ["name", "size", "kind", "days"],
};

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A list of distinct strings, each passing `ok`, at most `max` long.
 * @param {unknown} value @param {(item: string) => boolean} ok @param {number} max
 */
const listOf = (value, ok, max) =>
  Array.isArray(value) &&
  value.length <= max &&
  new Set(value).size === value.length &&
  value.every((item) => typeof item === "string" && ok(item));

/** @param {unknown} value @param {string[]} keys */
const isSort = (value, keys) => {
  if (!isObject(value) || Object.keys(value).length !== 2) return false;
  const { key, dir } = value;
  return typeof key === "string" && keys.includes(key) && (dir === 1 || dir === -1);
};

const isId = (/** @type {string} */ id) => id.length >= 1 && id.length <= ID_MAX;

/** @type {Record<string, (value: unknown) => boolean>} */
const CHECKS = {
  sort: (v) => isSort(v, SORTS.sort),
  trashSort: (v) => isSort(v, SORTS.trashSort),
  cols: (v) => listOf(v, (c) => COLUMNS.includes(c), COLUMNS.length),
  types: (v) => listOf(v, (t) => TYPES.includes(t), TYPES.length),
  pins: (v) => listOf(v, isId, PINS_MAX),
  // Files, links and folders that come ticked when the phone chooses what to show.
  preselected: (v) => listOf(v, isId, PRESELECTED_MAX),
  // The card that says what Your Page is, dismissed for good.
  pageIntro: (v) => v === "dismissed",
};

/**
 * Whether `raw` is a preferences object: sort, trashSort, cols, types, pins, preselected and pageIntro, any of them, each
 * within its caps and nothing else. A page's save may carry only what changed.
 * @param {unknown} raw
 */
export const isPrefs = (raw) =>
  isObject(raw) && Object.entries(raw).every(([key, value]) => Object.hasOwn(CHECKS, key) && CHECKS[key]?.(value));
