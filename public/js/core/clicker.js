// A presenter's clicker sends F5 (its play button), Home and End, and B or a full stop (its blank button): loaded as soon
// as the viewer shows its first item, so the first key is already intercepted (F5 would reload the page mid-talk).

/** Home and End: the first and the last page (`go` clamps the far one). */
const EDGES = /** @type {Record<string, number>} */ ({ Home: 0, End: Number.MAX_SAFE_INTEGER });

/**
 * @param {{
 *   live: () => boolean,
 *   typing: (target: EventTarget | null) => boolean,
 *   presenting: () => boolean,
 *   pages: () => boolean,
 *   start?: () => void,
 *   jump: (to: number) => void,
 *   blank: () => void,
 *   lift: () => boolean,
 * }} h `live`: an item is shown and the viewer is not parked; `start`: present it, where a key may; `blank`: black, or
 *   the picture again; `lift`: the picture again, and whether it was black
 */
export function clickerKeys(h) {
  document.addEventListener("keydown", (e) => {
    const edge = EDGES[e.key];
    if (e.altKey || e.ctrlKey || e.metaKey || !h.live()) return;
    // Only while presenting, where nothing on the page takes typing (WCAG 2.1.4).
    if ((e.key === "b" || e.key === "B" || e.key === ".") && h.presenting()) {
      e.preventDefault();
      if (!e.repeat) h.blank();
    } else if (e.key === " " && !(e.target instanceof HTMLButtonElement) && h.presenting() && h.lift())
      e.preventDefault();
    if (e.key !== "F5" && edge === undefined) return;
    if (e.key === "F5") {
      // Where no key presents, F5 at rest is the browser's.
      if (!h.start && !h.presenting()) return;
      e.preventDefault();
      if (!e.repeat && !h.typing(e.target) && !h.presenting()) h.start?.();
    } else if (h.pages() && !h.typing(e.target)) {
      e.preventDefault();
      h.jump(edge ?? 0);
    }
  });
}
