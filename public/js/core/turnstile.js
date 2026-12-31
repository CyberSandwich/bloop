// Turnstile, loaded on the first focus of a field (never at first paint) and run invisibly on submit. The script's URL
// goes through the Trusted Types policy of core/tt.js; a token is single use, so every submit asks for a fresh one.
import { TURNSTILE_SCRIPT, turnstileUrl } from "./tt.js";

/** @typedef {{render(host: HTMLElement, o: object): string, execute(id: string): void, reset(id: string): void}} Widget */

/** A script with no answer by now counts as blocked. */
const LOAD_MS = 20_000;

/** @type {Promise<Widget> | undefined} */
let script;

/** @returns {Promise<Widget>} a failed load can be tried again */
function load() {
  script ??= new Promise((done, fail) => {
    const tag = document.createElement("script");
    tag.async = true;
    tag.src = turnstileUrl(TURNSTILE_SCRIPT);
    const lost = () => {
      clearTimeout(slow);
      script = undefined;
      tag.remove();
      fail(new Error("turnstile_script"));
    };
    // The load alone: the check itself may wait for a person's tap.
    const slow = setTimeout(lost, LOAD_MS);
    tag.onload = () => {
      clearTimeout(slow);
      done(/** @type {any} */ (globalThis).turnstile);
    };
    tag.onerror = lost;
    document.head.append(tag);
  });
  return script;
}

/**
 * @param {HTMLElement} host where the widget mounts (an invisible one shows nothing unless it needs a tap)
 * @param {string} action the route's action: a token made for another action is refused
 * @param {() => Promise<string | null>} siteKey the server's key (auth/net.js), asked with the script on the first intent; a null is asked again
 */
export function turnstile(host, action, siteKey) {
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
      if (!sitekey) return null;
      return new Promise((resolve) => {
        waiting?.fail();
        waiting = { ok: resolve, fail: () => resolve(null) };
        if (id === undefined) {
          id = widget.render(host, {
            sitekey,
            action,
            execution: "execute",
            appearance: "interaction-only",
            // Room for it only while it shows (auth.css `.captcha`).
            "before-interactive-callback": () => host.classList.add("is-asking"),
            "after-interactive-callback": () => host.classList.remove("is-asking"),
            callback: (/** @type {string} */ t) => waiting?.ok(t),
            "error-callback": () => waiting?.fail(),
            "timeout-callback": () => waiting?.fail(),
            "unsupported-callback": () => waiting?.fail(),
          });
        } else widget.reset(id);
        widget.execute(id);
      });
    },
  };
}
