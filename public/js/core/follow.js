// A press followed as it is dragged: every handle, and the list's gestures.

/**
 * Follows one press until its button is up (or a move finds none). `onMove` runs for each move once the pointer is
 * `slop` px from where it went down, `first` on the first; the pointer is held on the page from then, so a press that
 * never moves stays a click. `onUp` is told whether it ever moved. `hold` takes the pointer: a handle its own, so it stays lit.
 * @param {PointerEvent} e @param {number} slop @param {(m: PointerEvent, first: boolean) => void} onMove @param {(moved: boolean) => void} [onUp] @param {HTMLElement} [hold]
 */
export function follow(e, slop, onMove, onUp, hold = document.documentElement) {
  const stop = new AbortController();
  let began = false;
  const end = () => {
    stop.abort();
    if (hold.hasPointerCapture(e.pointerId)) hold.releasePointerCapture(e.pointerId);
    onUp?.(began);
  };
  addEventListener(
    "pointermove",
    (m) => {
      if (!m.buttons) return end();
      if (!began && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < slop) return;
      if (!began) {
        // The pointer may already be up (the module came in late): there is nothing to hold then.
        try {
          hold.setPointerCapture(e.pointerId);
        } catch {
          return end();
        }
        getSelection()?.removeAllRanges();
      }
      onMove(m, !began);
      began = true;
    },
    { signal: stop.signal },
  );
  addEventListener("pointerup", end, { signal: stop.signal });
  addEventListener("pointercancel", end, { signal: stop.signal });
}
