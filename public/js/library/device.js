// What this device remembers of the file manager (the sidebar's folds, the sizes of its panes): a choice of the device,
// not the account's, so it never goes to the server.
import { createStore } from "../core/store.js";

export const device = createStore(
  (() => {
    try {
      return globalThis.localStorage;
    } catch {
      return null;
    }
  })(),
);
