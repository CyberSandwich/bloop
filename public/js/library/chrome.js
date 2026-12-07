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
}
