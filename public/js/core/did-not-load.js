// The one toast for a lazy part that did not load. It is the fallback of every lazy import, so it is on the first load and
// cannot itself be lazy; refusal.js, the refused-file words, is.
import { OFFLINE_LINE } from "../shared/errors.js";

/**
 * The toast for a lazy `import()` that failed (design rule 6's fallback): "Length Didn't Load". A deploy replaced the
 * build this page came from, or the network was away, and Reload mends both; offline it says to check the connection first.
 * @param {string} thing Title Case, no period
 * @returns {{title: string, body: string, tone: "error", action: {label: string, run: () => void}}}
 */
export const didntLoad = (thing) => ({
  title: `${thing} Didn't Load`,
  body: globalThis.navigator?.onLine === false ? OFFLINE_LINE : "",
  tone: "error",
  action: { label: "Reload", run: () => globalThis.location.reload() },
});
