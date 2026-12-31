// What the screen page forgets when a session ends (seam: residue). The server side (links
// revoked, `Clear-Site-Data: "storage"` on the screen's own end) does not depend on this running.
import { SID_KEY } from "./core/store.js";

/**
 * @param {object} deps
 * @param {{remove(key: string): void}} deps.store the page's session store
 * @param {{reset(): void}} deps.launcher drops links and closes the PDF window
 * @param {Pick<Storage, "length" | "key" | "removeItem"> | null} deps.storage the raw sessionStorage, to sweep `bloop.*` keys
 * @param {() => void} deps.cleanUrl drop anything but the path and the mode from the address bar
 */
export function createResidue({ store, launcher, storage, cleanUrl }) {
  /** The stored credential and every `bloop.*` key. Idempotent. */
  function forget() {
    store.remove(SID_KEY);
    try {
      const keys = Array.from({ length: storage?.length ?? 0 }, (_, i) => storage?.key(i) ?? "");
      for (const key of keys) if (key.startsWith("bloop.")) storage?.removeItem(key);
    } catch {
      // storage blocked: nothing was stored
    }
  }

  return {
    forget,

    /** Runs on `ended` and `closed`. Idempotent. */
    clear() {
      launcher.reset();
      forget();
      cleanUrl();
    },
  };
}
