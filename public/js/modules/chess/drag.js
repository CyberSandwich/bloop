// Dragging for board.js, beside the tap: one pointer, listeners on the board alone, so removing the board removes them.
const FAR = 5; // a finger that wanders less than this still taps

/**
 * @param {HTMLElement} root the board
 * @param {(at: string) => boolean} pick marks a square's moves; false: nothing to move from there
 * @param {(at: string) => void} drop the piece was let go over this square, "" for outside
 * @returns {() => boolean} whether the click now arriving only ends a drag
 */
export function drag(root, pick, drop) {
  /** @type {{id: number, x: number, y: number, piece: HTMLElement, at: string, live: boolean} | null} */
  let held = null;
  let ended = false;

  const end = (/** @type {string} */ at) => {
    if (!held) return;
    const { piece, live } = held;
    held = null;
    if (!live) return;
    ended = true;
    // The click of this drag comes before that, a key press after it.
    setTimeout(() => {
      ended = false;
    });
    piece.style.translate = "";
    piece.classList.remove("held");
    drop(at);
  };
  const squareOf = (/** @type {EventTarget | null} */ target) => {
    const square = target instanceof Element ? target.closest("[data-at]") : null;
    return square instanceof HTMLElement && root.contains(square) ? square : null;
  };

  root.addEventListener("pointerdown", (e) => {
    const square = squareOf(e.target);
    const piece = square?.firstElementChild;
    if (held || !square || e.button !== 0 || !(piece instanceof HTMLElement) || !piece.className) return;
    held = { id: e.pointerId, x: e.clientX, y: e.clientY, piece, at: square.dataset.at ?? "", live: false };
  });
  root.addEventListener("pointermove", (e) => {
    if (held?.id !== e.pointerId) return;
    const dx = e.clientX - held.x;
    const dy = e.clientY - held.y;
    if (!held.live) {
      if (Math.hypot(dx, dy) < FAR) return;
      if (!pick(held.at)) {
        held = null;
        return;
      }
      held.live = true;
      held.piece.classList.add("held");
      root.setPointerCapture(e.pointerId);
    }
    held.piece.style.translate = `${dx}px ${dy}px`;
  });
  root.addEventListener("pointerup", (e) => {
    if (held?.id === e.pointerId) end(squareOf(document.elementFromPoint(e.clientX, e.clientY))?.dataset.at ?? "");
  });
  root.addEventListener("pointercancel", (e) => {
    if (held?.id === e.pointerId) end("");
  });
  return () => ended;
}
