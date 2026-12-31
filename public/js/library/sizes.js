// The sidebar's and the pane's sizes, and whether they are shown, kept on this device: a window is a device's, not the
// account's. The large view's thumbnails and a session's notes are sized here too and never kept: each load has the best
// layout for its window. Restored once the chrome is in (first paint draws the default), saved when a drag or a toggle changes them.
/** @import {createStore} from "./state.js" */
import { fit } from "../core/placement.js";
import { byId } from "../core/ui.js";
import { device } from "./device.js";
import { railSize, SIDE_COLLAPSE, SIDE_MAX } from "./gesture.js";

const KEY = "fm.sizes";
const WIDTH = { side: "--side-w", pane: "--pane-w", rail: "--rail-w", notes: "--notes-set", page: "--page-set" };
/** What stands outside the app, in a dialog or a page of its own: set on the page, for as long as it is open. */
const APART = /** @type {const} */ (["rail", "notes", "page"]);

/** @typedef {{side?: number, pane?: number, sideHidden?: boolean, paneOn?: boolean}} Sizes */

/** What the device kept, each part only if it is the right kind. @returns {Sizes} */
function read() {
  try {
    const kept = JSON.parse(device.get(KEY) ?? "{}");
    const wide = (/** @type {unknown} */ n) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined);
    const flag = (/** @type {unknown} */ b) => (typeof b === "boolean" ? b : undefined);
    return {
      side: wide(kept.side),
      pane: wide(kept.pane),
      sideHidden: flag(kept.sideHidden),
      paneOn: flag(kept.paneOn),
    };
  } catch {
    return {};
  }
}

/** @param {Sizes} change */
const write = (change) => device.set(KEY, JSON.stringify({ ...read(), ...change }));

/** Sets a width; none puts the default back. @param {keyof typeof WIDTH} which @param {number | null} px */
export function setWidth(which, px) {
  const app = /** @type {readonly string[]} */ (APART).includes(which) ? document.documentElement : byId("app");
  if (px === null) app.style.removeProperty(WIDTH[which]);
  else app.style.setProperty(WIDTH[which], `${px}px`);
}

/**
 * A drag of the thumbnails' edge from `x`: as wide as it goes, or shut (large-view.js hears that).
 * @param {HTMLElement} edge @param {number} x @returns {(to: number) => void}
 */
export function railDrag(edge, x) {
  const rail = /** @type {HTMLElement} */ (edge.parentElement);
  // --rail counts the inset before the card, which its margin above has too.
  const from = rail.offsetWidth + Number.parseFloat(getComputedStyle(rail).marginTop) - x;
  return (to) => {
    const size = railSize(from + to);
    if (size) setWidth("rail", Math.round(size));
    else edge.dispatchEvent(new Event("rail-shut", { bubbles: true }));
  };
}

/** Sets a width, and keeps it for the next load. @param {"side" | "pane"} which @param {number | null} px */
export function keepWidth(which, px) {
  setWidth(which, px);
  write({ [which]: px ?? undefined });
}

/** Restores what the device kept, then keeps the toggles as they change. @param {ReturnType<typeof createStore>} state */
export function mountSizes(state) {
  const kept = read();
  if (kept.side) setWidth("side", Math.min(Math.max(kept.side, SIDE_COLLAPSE), SIDE_MAX));
  if (kept.pane) setWidth("pane", kept.pane);
  const flags = { sideHidden: kept.sideHidden, paneOn: kept.paneOn };
  state.set(Object.fromEntries(Object.entries(flags).filter(([, v]) => v !== undefined)));
  state.on(["sideHidden", "paneOn"], (s) => write({ sideHidden: s.sideHidden, paneOn: s.paneOn }));
  // Both handles stand beside the list, in its middle (library-chrome.css .fm-edge, .fm-divide).
  const list = byId("list");
  const columns = byId("files").parentElement;
  fit.add(list, () => columns?.style.setProperty("--list-h", `${list.offsetHeight}px`));
}
