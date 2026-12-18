// The one toast for a lazy part that did not load. It is the fallback of every lazy import, so it is on the first load and
// cannot itself be lazy; refusal.js, the refused-file words, is.
import { OFFLINE_LINE } from "../shared/errors.js";

/**
 * The toast for a lazy `import()` that failed (design rule 6's fallback): "Length Didn't Load". Online, the cause is a
 * deploy that replaced the build this page came from, so its Reload button is the whole fix; offline it says to check
 * the connection.
 * @param {string} thing Title Case, no period
 * @returns {{title: string, body: string, tone: "error", action?: {label: string, run: () => void}}}
 */
export const didntLoad = (thing) =>
  globalThis.navigator?.onLine === false
    ? { title: `${thing} Didn't Load`, body: OFFLINE_LINE, tone: "error" }
    : {
        title: `${thing} Didn't Load`,
        body: "",
        tone: "error",
        action: { label: "Reload", run: () => globalThis.location.reload() },
      };
