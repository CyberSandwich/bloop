// The one table of the library's lazy regions: each is its module and the sheets it draws with, fetched whole, so a region holds no
// lazy hop of its own (its static imports are its own). `need` loads and starts one on its first use; `warm` only fetches it
// on the signals that come before. First paint imports none of them, nor this table (library.js loads it).

/** A module that exports `start` is wired once and answers what it returns; any other answers itself.
 * @template {() => Promise<any>} L @typedef {Awaited<ReturnType<L>> extends {start: (...a: any[]) => infer R} ? R : Awaited<ReturnType<L>>} StartedOf */

/**
 * @template {Record<string, () => Promise<any>>} T
 * @param {T} table the loaders, one import() each
 */
export function createParts(table) {
  /** @type {Record<string, Promise<any> | undefined>} */
  const fetched = {};
  /** Each region as started, once asked for. @type {{[K in keyof T]?: Promise<StartedOf<T[K]> | null>}} */
  const loaded = {};

  /** A failed fetch is forgotten, so the next ask tries again. @param {keyof T & string} name */
  function fetchPart(name) {
    fetched[name] ??= table[name]?.().catch((error) => {
      fetched[name] = undefined;
      throw error;
    });
    return /** @type {Promise<any>} */ (fetched[name]);
  }

  return {
    loaded,
    /** Fetches a region without starting it; a failure is dropped, and a later `need` tries again. @param {keyof T & string} name */
    warm(name) {
      fetchPart(name).catch(() => {});
    },
    /**
     * The started region, or null when it did not load (the caller falls back).
     * @template {keyof T & string} K @param {K} name @returns {Promise<StartedOf<T[K]> | null>}
     */
    need(name) {
      const held = /** @type {Record<string, Promise<unknown> | undefined>} */ (loaded);
      held[name] ??= fetchPart(name)
        .then((m) => ("start" in m ? m.start() : m))
        .catch((error) => {
          console.error(`library/${name} failed`, error);
          held[name] = undefined;
          return null;
        });
      return /** @type {Promise<StartedOf<T[K]> | null>} */ (held[name]);
    },
  };
}

/** A region with the sheets it draws with, fetched together: the module is the answer, a sheet that fails shows it unstyled.
 * @param {() => Promise<any>} load @param {string[]} css */
const withSheets =
  (load, ...css) =>
  async () => {
    const [module] = await Promise.all([
      load(),
      import("../core/lazy.js").then((m) => Promise.all(css.map((href) => m.styled(href)))),
    ]);
    return module;
  };

/** The clocks and tints of what moves (core/motion.js): each region that moves something loads them with its own. */
const MOTION = "/css/library-motion.css";

/** What a drag draws: the band, the resize and the column drag, the ghost, the drop marks. */
const DRAG = "/css/library-drag.css";

/** @typedef {typeof table} Regions */
const table = {
  chrome: withSheets(
    () => import("./chrome.js"),
    MOTION,
    "/css/dock.css",
    "/css/library-chrome.css",
    "/css/library-menus.css",
  ),
  pane: withSheets(() => import("./pane.js"), MOTION, "/css/library-pane.css"),
  // library-menus.css keeps the dock from under a sheet's foot bar, where no chrome loaded it (the phone's chooser).
  info: withSheets(() => import("./info-sheet.js"), MOTION, "/css/library-pane.css", "/css/library-menus.css"),
  large: withSheets(() => import("./large.js"), MOTION, "/css/library-pane.css", "/css/library-large.css"),
  pointer: withSheets(() => import("./pointer.js"), MOTION, DRAG),
  dnd: withSheets(() => import("./dnd.js"), MOTION, DRAG),
  writes: withSheets(() => import("./writes.js"), MOTION, "/css/library-writes.css"),
  share: withSheets(() => import("./share.js"), "/css/page-sheets.css"),
  download: () => import("./download.js"),
  upload: withSheets(() => import("./upload.js"), MOTION, "/css/library-upload.css"),
  fix: () => import("./fix.js"),
  player: () => import("./link-player.js"),
  dialogs: () => import("./dialogs.js"),
  search: () => import("./search.js"),
  text: () => import("./preview-text.js"),
  markdown: () => import("./markdown.js"),
};

export const { need, warm } = createParts(table);
