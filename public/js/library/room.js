// The window's own box: an unseen element as large as the viewport, so a region reads the room it has from it and
// follows it through the page's one observer (core/placement.js fit), never from the window's size.
import { byId, el } from "../core/ui.js";

/** @type {HTMLElement | null} */
let box = null;

export function room() {
  if (!box) {
    box = el("div", { class: "fm-view", "aria-hidden": "true" });
    byId("app").append(box);
  }
  return box;
}

/** A custom property's length in px, on `node` (a token the page's CSS owns, written in px). @param {Element} node @param {string} name */
export const tokenPx = (node, name) => Number.parseFloat(getComputedStyle(node).getPropertyValue(name));

/** The page's inset from the window's edge, as the app's padding resolves it (base.css steps it with the window). */
export const insetPx = () => Number.parseFloat(getComputedStyle(byId("app")).paddingLeft);
