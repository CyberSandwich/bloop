// The mechanism behind the file manager's lazy regions, and /library's own: a table is name -> module (and the sheets it draws
// with), `need` loads and starts a region on its first use, `warm` only fetches it on the signals that come before. /files'
// regions are the table in regions.js; the /library names here leave at the S7 cutover.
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

const table = {
  menu: () => import("./menu.js"),
  trash: () => import("./trash.js"),
  sort: () => import("./sort.js"),
  preview: () => import("./preview.js"),
  present: () => import("./present.js"),
  socket: () => import("./socket.js"),
  reorder: () => import("./reorder.js"),
  sample: () => import("./sample.js"),
  more: () => import("./more.js"),
  intake: () => import("./intake.js"),
  folders: () => import("./folders.js"),
  select: () => import("./select.js"),
};
/** @typedef {typeof table} Modules */
/** @template {keyof Modules} K @typedef {StartedOf<Modules[K]>} Started */

export const { need, loaded } = createParts(table);
