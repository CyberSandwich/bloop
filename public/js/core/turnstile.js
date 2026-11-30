// Turnstile, loaded on the first focus of a field (never at first paint) and run invisibly on submit. The script's URL
// goes through the Trusted Types policy of core/tt.js; a token is single use, so every submit asks for a fresh one.
import { createApi } from "./api.js";
import { TURNSTILE_SCRIPT, turnstileUrl } from "./tt.js";

/** @typedef {{render(host: HTMLElement, o: object): string, execute(id: string): void, reset(id: string): void}} Widget */

/** @type {Promise<Widget> | undefined} */
let script;

/** @returns {Promise<Widget>} a failed load can be tried again */
function load() {
  script ??= new Promise((done, fail) => {
    const tag = document.createElement("script");
    tag.async = true;
    tag.src = turnstileUrl(TURNSTILE_SCRIPT);
    tag.onload = () => done(/** @type {any} */ (globalThis).turnstile);
    tag.onerror = () => {
      script = undefined;
      tag.remove();
      fail(new Error("turnstile_script"));
    };
    document.head.append(tag);
  });
  return script;
}

/**
 * @param {HTMLElement} host where the widget mounts (an invisible one shows nothing unless it needs a tap)
 * @param {string} action the route's action: a token made for another action is refused
 */
export function turnstile(host, action) {
  /** The site key comes from the server's config, fetched with the script on the first intent. @type {Promise<string | null> | undefined} */
  let key;
  const siteKey = () =>
    (key ??= createApi()
      .get("/api/auth/config")
      .then((res) => (res.ok ? (res.value.turnstileSiteKey ?? null) : null)));
  /** @type {string | undefined} */
  let id;
  /** @type {{ok: (token: string) => void, fail: () => void} | null} */
  let waiting = null;
  return {
    /** Starts the script download; a failure surfaces at `token()`. */
    warm: () => Promise.all([load(), siteKey()]).catch(() => {}),
    /** A fresh token, or null when the widget could not run (blocked script, network, challenge failed). @returns {Promise<string | null>} */
    async token() {
      let widget;
      let sitekey;
      try {
        [widget, sitekey] = await Promise.all([load(), siteKey()]);
      } catch {
        return null;
      }
      if (!sitekey) {
        key = undefined;
        return null;
      }
      return new Promise((resolve) => {
        waiting?.fail();
        waiting = { ok: resolve, fail: () => resolve(null) };
        if (id === undefined) {
          id = widget.render(host, {
            sitekey,
            action,
            execution: "execute",
            appearance: "interaction-only",
            callback: (/** @type {string} */ t) => waiting?.ok(t),
            "error-callback": () => waiting?.fail(),
            "timeout-callback": () => waiting?.fail(),
          });
        } else widget.reset(id);
        widget.execute(id);
      });
    },
  };
}
