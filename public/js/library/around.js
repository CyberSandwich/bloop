// What stands around a member's list wherever it is shown, the Library and the page where files are chosen alike: the kept
// sizes, the sidebar, the dock, the storage meter, the menus, the pane and the gestures. A visitor's page has no sidebar
// and no storage, and takes viewing.js alone. Its sheets are regions.js's `AROUND`.
/** @import {Host} from "./commands.js" */
import { mountSide } from "./side.js";
import { mountSizes } from "./sizes.js";
import { mountStorage } from "./storage.js";
import { mountActs, mountFrame } from "./viewing.js";

/** @param {ReturnType<typeof import("./state.js").createStore>} state @param {Host} host */
export function mountAround(state, host) {
  // The sizes this device kept are in before the sidebar and the pane draw.
  mountSizes(state);
  // The sidebar decides which add actions it holds, which the dock then leaves out.
  mountSide(state);
  mountFrame(state);
  mountStorage(state);
  mountActs(state, host);
}
