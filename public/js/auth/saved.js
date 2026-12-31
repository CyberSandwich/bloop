// What this device remembers of passkeys: that it has one, so the offer after a code log-in (offer.js) stays away.
import { keptStore } from "../core/store.js";

export const SAVED_KEY = "bloop.passkey";

/** localStorage when the browser allows touching it. */
export function deviceStore() {
  try {
    return keptStore(globalThis.localStorage);
  } catch {
    return keptStore(null);
  }
}

/**
 * Called once the server has taken a passkey that was made or used here; one of another device's says nothing of this one.
 * @param {{authenticatorAttachment?: string}} [credential]
 */
export function savedHere(credential) {
  if (credential?.authenticatorAttachment !== "cross-platform") deviceStore().set(SAVED_KEY, "1");
}
