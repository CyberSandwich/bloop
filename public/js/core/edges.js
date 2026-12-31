// Whether a box that scrolls inside itself holds more under its foot (`is-more`) or over its top (`is-past`): its page fades
// those edges (notes.css, choose.css), so that no line is cut through and it is seen to go on.

/** @param {HTMLElement} box @param {Element} inner what it scrolls @returns {() => void} says it again, after a change that moves nothing */
export function markEdges(box, inner) {
  const mark = () => {
    box.classList.toggle("is-more", box.scrollHeight - box.scrollTop - box.clientHeight > 4);
    box.classList.toggle("is-past", box.scrollTop > 4);
  };
  box.addEventListener("scroll", mark, { passive: true });
  // The box as the page places it, what is in it as its size sets it.
  const sizes = new ResizeObserver(mark);
  for (const node of [box, inner]) sizes.observe(node);
  return mark;
}
