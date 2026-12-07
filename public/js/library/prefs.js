// The account's saved preferences (PUT /api/me/prefs, shared/prefs.js): a change shows at once and is sent; a refused one
// puts the page back and says so. Only what changed is sent.
/** @import {State} from "./files-state.js" */
import { createApi } from "../core/api.js";
import { C } from "../core/copy-files-chrome.js";
import { toast } from "../core/toast.js";
import { store } from "./files-state.js";

const api = createApi();

/** @param {Partial<Pick<State, "pins" | "types">>} patch */
export async function savePrefs(patch) {
  const state = store.get();
  const was = Object.fromEntries(
    Object.keys(patch).map((key) => [key, state[/** @type {keyof typeof patch} */ (key)]]),
  );
  store.set(patch);
  const reply = await api.call("PUT", "/api/me/prefs", { body: patch });
  if (reply.ok) return;
  store.set(was);
  toast({ title: C.prefsLost.title, body: C.prefsLost.body, error: true });
}
