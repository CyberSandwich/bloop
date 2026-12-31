/**
 * What no page's first screen needs (a toast's sheet, a loader's), asked for once the page has painted and is idle, so it
 * takes no part of the first load. A frame's callback runs before that frame is painted, what it leaves for later after.
 * @param {() => unknown} ask
 */
export const afterPaint = (ask) =>
  globalThis.requestAnimationFrame?.(() => void (globalThis.requestIdleCallback ?? setTimeout)(ask));
