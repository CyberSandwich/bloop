// The account's saved preferences (PUT /api/me/prefs, shared/prefs.js): a change shows at once and is sent; a refused one
// puts the page back and says so. Only what changed is sent.
/** @import {State} from "./state.js" */
import { createApi } from "../core/api.js";
import { C } from "../core/copy-library-chrome.js";
import { solved, toast } from "../core/toast.js";
import { store } from "./state.js";

const api = createApi();

/** @typedef {Partial<Pick<State, "pins" | "types" | "cols">>} Prefs */

/**
 * @param {Prefs} patch
 * @param {Prefs} [was] what the page held before, when a drag already shows the change (it is put back if refused)
 */
export async function savePrefs(patch, was = held(patch)) {
  store.set(patch);
  const reply = await api.call("PUT", "/api/me/prefs", { body: patch });
  if (reply.ok) return solved(C.prefsLost.title);
  store.set(was);
  toast({ title: C.prefsLost.title, body: C.prefsLost.body, tone: "error" });
}

/** What the page holds now of what `patch` changes. @param {Prefs} patch @returns {Prefs} */
function held(patch) {
  const state = store.get();
  return Object.fromEntries(Object.keys(patch).map((key) => [key, state[/** @type {keyof Prefs} */ (key)]]));
}
