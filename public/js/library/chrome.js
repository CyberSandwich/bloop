// The regions around the list: the sidebar, the dock, the storage meter and the keyboard. None is part of first paint (the
// list is), so they load after it, their style first; each takes the one store and registers its own commands.
/** @import {createStore} from "./files-state.js" */
import { styled } from "../core/lazy.js";
import { mountDock } from "./dock.js";
import "./keys.js";
import "./pick.js";
import { mountSide } from "./side.js";
import { mountStorage } from "./storage.js";

/** @param {ReturnType<typeof createStore>} state */
export async function mountChrome(state) {
  await styled("/css/files-chrome.css");
  // The sidebar decides which add actions it holds, which the dock then leaves out.
  mountSide(state);
  mountDock(state);
  mountStorage(state);
}
