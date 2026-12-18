// The dock (components.css, the dock), the library's and the phone's: glass bars of framed buttons at the window's foot,
// the primary ink; each page draws its own bars. The page keeps `--dock-h` of room under its list, so its last row
// scrolls clear of the bar, and a toast rises above it (`--toast-lift`).

/** A token's length in px on `node` (written in px by base.css). @param {Element} node @param {string} name */
const px = (node, name) => Number.parseFloat(getComputedStyle(node).getPropertyValue(name)) || 0;

/**
 * Writes the room the dock needs from its height: `--dock-h` on `host` (the list's room under it, the dock's height and
 * the pad past it), `--toast-lift` on the body (a toast just above it). An empty dock keeps the inset alone.
 * @param {HTMLElement} dock @param {HTMLElement} host
 * @returns {number} the dock's height
 */
export function settleDock(dock, host) {
  const height = dock.offsetHeight;
  host.style.setProperty("--dock-h", height ? `${height + px(dock, "--dock-pad")}px` : "var(--inset)");
  document.body.style.setProperty("--toast-lift", `${height && height + px(dock, "--toast-gap")}px`);
  return height;
}
