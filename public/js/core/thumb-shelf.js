// The local previews a page holds (core/thumb.js makes them), by the key of what each belongs to: made one at a time (a
// hundred pictures are not decoded at once), and each let go on `drop`.
import { dropThumb } from "./own-thumbs.js";

/**
 * @param {(file: File) => Promise<string | null>} make the maker, `fileThumb`; a test passes its own
 */
export function thumbShelf(make) {
  /** @type {Map<string, {url: string | null, dead: boolean}>} */
  const held = new Map();
  let queue = Promise.resolve();
  /** @param {{url: string | null, dead: boolean}} e */
  const free = (e) => {
    e.dead = true;
    if (e.url) dropThumb(e.url);
    e.url = null;
  };
  return {
    /** @param {string} key @param {File} file @returns {Promise<string | null>} its key; null when it could not be made or `key` was dropped meanwhile */
    show(key, file) {
      const e = { url: /** @type {string | null} */ (null), dead: false };
      held.set(key, e);
      const run = queue.then(() => (e.dead ? null : make(file)));
      queue = run.then(
        () => {},
        () => {},
      );
      return run.then((url) => {
        if (url && e.dead) dropThumb(url);
        else e.url = url;
        return e.dead ? null : url;
      });
    },
    /** @param {string} key @returns {string | null} */
    get: (key) => held.get(key)?.url ?? null,
    /** Names the same preview by more keys. @param {string} key @param {...string} more */
    alias(key, ...more) {
      const e = held.get(key);
      if (e) for (const k of more) held.set(k, e);
    },
    /** @param {string} key every key of its preview goes with it */
    drop(key) {
      const e = held.get(key);
      if (!e) return;
      free(e);
      for (const [k, v] of held) if (v === e) held.delete(k);
    },
  };
}
