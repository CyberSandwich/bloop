// The sidebar's and the pane's widths, and whether each is shown, kept on this device: a window is a device's, not the
// account's. Restored once the chrome is in (first paint draws the default), saved when a drag or a toggle changes them.
/** @import {createStore} from "./files-state.js" */
import { byId } from "../core/ui.js";
import { device } from "./device.js";
import { SIDE_COLLAPSE, SIDE_MAX } from "./gesture.js";

const KEY = "fm.sizes";
const WIDTH = { side: "--side-w", pane: "--pane-w" };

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

/** Sets a width on the app, and keeps it; none puts the default back. @param {"side" | "pane"} which @param {number | null} px */
export function setWidth(which, px) {
  const app = byId("app");
  if (px === null) app.style.removeProperty(WIDTH[which]);
  else app.style.setProperty(WIDTH[which], `${px}px`);
}

/** Keeps the widths the page now shows. @param {"side" | "pane"} which @param {number | null} px */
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
}
