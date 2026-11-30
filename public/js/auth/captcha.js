// Turnstile for a sign-in page: warmed on the first focus of its field, run on submit. The widget's module and the
// site key load together on that first intent, never at first paint.
import { config } from "./net.js";

/** @param {HTMLElement} host @param {string} action */
export function captcha(host, action) {
  /** @type {Promise<{token: () => Promise<string | null>} | null> | undefined} */
  let ready;
  const warm = () =>
    (ready ??= (async () => {
      const [cfg, mod] = await Promise.all([config(), import("../core/turnstile.js").catch(() => null)]);
      const key = cfg.ok ? cfg.value.turnstileSiteKey : null;
      if (!key || !mod) {
        ready = undefined;
        return null;
      }
      const widget = mod.turnstile(host, key, action);
      widget.warm();
      return widget;
    })());
  return {
    warm: () => void warm(),
    /** A fresh token, or null when no widget could run. @returns {Promise<string | null>} */
    token: async () => (await warm())?.token() ?? null,
  };
}
