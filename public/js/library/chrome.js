// The regions around the list: the sidebar, the dock, the storage meter, the keyboard and the menus. None is part of first
// paint (the list is), so they load after it, their style first; each takes the one store and registers its own commands.
/** @import {createStore} from "./files-state.js" */
/** @import {Host} from "./commands.js" */
import { styled } from "../core/lazy.js";
import { mountDock } from "./dock.js";
import "./keys.js";
import { mountMenus } from "./menus.js";
import "./pick.js";
import { mountSide } from "./side.js";
import { mountStorage } from "./storage.js";

/** @param {ReturnType<typeof createStore>} state @param {Host} host */
export async function mountChrome(state, host) {
  await Promise.all([styled("/css/files-chrome.css"), styled("/css/files-menus.css")]);
  // The sidebar decides which add actions it holds, which the dock then leaves out.
  mountSide(state);
  mountDock(state);
  mountStorage(state);
  mountMenus(host);
  watchPane(state, host);
}

/** The preview pane loads with the first selection (its style first), and takes the store from then on. @param {ReturnType<typeof createStore>} state @param {Host} host */
function watchPane(state, host) {
  let asked = false;
  const watch = (/** @type {import("./files-state.js").State} */ s) => {
    if (asked || s.sel.size === 0) return;
    asked = true;
    void Promise.all([styled("/css/files-pane.css"), import("./pane.js")]).then(([, pane]) =>
      pane.mountPane(state, host),
    );
  };
  state.on(["sel"], watch);
  watch(state.get());
}
