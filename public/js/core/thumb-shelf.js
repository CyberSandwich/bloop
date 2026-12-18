// The local previews a page holds (core/thumb.js makes them), by the key of what each belongs to: made one at a time (a
// hundred pictures are not decoded at once), and every object URL revoked on `drop`, on `clear` and when the page hides.

/**
 * @param {(file: File) => Promise<string | null>} make the maker, `fileThumb`; a test passes its own
 */
export function thumbShelf(make) {
  /** @type {Map<string, {url: string | null, dead: boolean}>} */
  const held = new Map();
  let queue = Promise.resolve();
  const page = /** @type {any} */ (globalThis);
  /** @param {{url: string | null, dead: boolean}} e */
  const free = (e) => {
    e.dead = true;
    if (e.url) URL.revokeObjectURL(e.url);
    e.url = null;
  };
  const clear = () => {
    for (const e of new Set(held.values())) free(e);
    held.clear();
  };
  page.addEventListener?.("pagehide", clear);
  return {
    /** @param {string} key @param {File} file @returns {Promise<string | null>} the URL; null when it could not be made or `key` was dropped meanwhile */
    show(key, file) {
      const e = { url: /** @type {string | null} */ (null), dead: false };
      held.set(key, e);
      const run = queue.then(() => (e.dead ? null : make(file)));
      queue = run.then(
        () => {},
        () => {},
      );
      return run.then((url) => {
        if (url && e.dead) URL.revokeObjectURL(url);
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
    clear,
    dispose() {
      clear();
      page.removeEventListener?.("pagehide", clear);
    },
  };
}
