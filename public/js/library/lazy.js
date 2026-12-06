// /library's lazy modules: one import() each, fetched on the first intent; a failed one falls back
// (design-surfaces.md "Library"). Each exports `start()`, which wires it once and returns what the page calls.
const modules = {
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
/** @typedef {typeof modules} Modules */
/** @template {keyof Modules} K @typedef {ReturnType<Awaited<ReturnType<Modules[K]>>["start"]>} Started */

/** Each module's start, once asked for. @type {{[K in keyof Modules]?: Promise<Started<K> | null>}} */
export const loaded = {};

/**
 * The started module, or null when it did not load (the caller falls back).
 * @template {keyof Modules} K @param {K} name @returns {Promise<Started<K> | null>}
 */
export function need(name) {
  const held = /** @type {Record<string, Promise<unknown> | undefined>} */ (loaded);
  held[name] ??= modules[name]()
    .then((m) => m.start())
    .catch((error) => {
      console.error(`library/${name} failed`, error);
      held[name] = undefined;
      return null;
    });
  return /** @type {Promise<Started<K> | null>} */ (held[name]);
}
