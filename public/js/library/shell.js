// The Library's list on a page, the one way every page puts it up: the Library itself, the page where files are chosen
// (phone/choose.js) and a visitor's (visit.js). What stands around it comes after, from around.js, and what only an account
// has from own.js. A page never mounts one of the parts by itself, so what the Library has, all have.
/** @import {Host} from "./commands.js" */
import { fit, layoutFor } from "../core/placement.js";
import { spreadColumns } from "./columns.js";
import { mountList } from "./list.js";

const PRESSES = ["click", "keydown"];

/**
 * The page's presses go to `dispatch` once it is in; one made before that is done then.
 * @param {Promise<typeof import("./dispatch.js")>} dispatch @param {Host} host @param {{history?: boolean}} [how]
 */
async function take(dispatch, host, how) {
  /** @type {Event[]} */
  const early = [];
  const keep = (/** @type {Event} */ e) => void early.push(e);
  for (const type of PRESSES) document.addEventListener(type, keep);
  const { listen } = await dispatch;
  for (const type of PRESSES) document.removeEventListener(type, keep);
  listen(host, how);
  // A link's own click has done its work already.
  for (const e of early)
    if (e.target instanceof Element && (e.type === "keydown" || e.target.closest("[data-act]")))
      e.target.dispatchEvent(new /** @type {typeof Event} */ (e.constructor)(e.type, e));
}

/**
 * @param {ReturnType<typeof import("./state.js").createStore>} state
 * @param {Host} host its `ready` is set in the same task: a key pressed before what it waits for is in is held for it
 * @param {HTMLElement} main what holds the sidebar, the list and the pane
 * @param {HTMLElement} files the list's own column
 * @param {Promise<typeof import("./dispatch.js")>} dispatch what taps and keys do: the Library fetches it after its first
 *   paint, a page that has it already hands it over
 * @param {{history?: boolean}} [how] as `listen` has it
 * @returns {Promise<void>} once presses are taken
 */
export function mountShell(state, host, main, files, dispatch, how) {
  mountList(state);
  const taken = take(dispatch, host, how);
  // The only writer of the layout band: the page's CSS reads it as data-layout, the store's regions as `layout`. A session's
  // list is a panel over the window: its rows are the phone's, and the window's width says how it is used.
  const band = (width = main.clientWidth) => {
    const layout = layoutFor(state.get().show ? innerWidth : width);
    main.dataset.layout = state.get().show ? "phone" : layout;
    state.set({ layout });
  };
  fit.add(main, band);
  state.on(["show"], () => band());
  addEventListener("resize", () => state.get().show && band());
  fit.add(files, () => spreadColumns(files));
  return taken;
}
