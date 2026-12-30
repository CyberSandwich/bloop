// Where a toast stands on a page with one card: at the page's foot where that is free, else over the notice, else over the
// card and its switch, so it never covers what is filled in. It sets the stack's own lift (components.css --toast-lift).
const GAP = 8;
/** The card's own padding: a toast that only meets its side covers nothing. */
const EDGE = 16;

/** @param {Element | null | undefined} node its box, or null where it takes no room */
const boxOf = (node) => {
  const r = node?.getBoundingClientRect();
  return r?.width && r.height ? r : null;
};

/** @param {HTMLElement} main the card @param {HTMLElement} [notice] what stands under it */
export function keepClear(main, notice) {
  const { body } = document;
  const place = () => {
    const stack = document.querySelector("body > .toast-stack");
    const toasts = [...(stack?.children ?? [])].map(boxOf).filter((r) => r !== null);
    if (!stack || !toasts.length) return body.style.removeProperty("--toast-lift");
    const { bottom: at, height } = stack.getBoundingClientRect();
    const foot = at + (Number.parseFloat(body.style.getPropertyValue("--toast-lift")) || 0);
    const [left, right] = [Math.min(...toasts.map((r) => r.left)), Math.max(...toasts.map((r) => r.right))];
    const inWay = [notice?.querySelector(".toast:not(.out)"), main, main.querySelector(".tabs")]
      .map(boxOf)
      .filter((r) => r !== null)
      .sort((a, b) => b.bottom - a.bottom);
    let bottom = foot;
    for (const r of inWay)
      if (r.left + EDGE < right && r.right - EDGE > left && bottom > r.top - GAP && bottom - height < r.bottom + GAP)
        bottom = r.top - GAP;
    // Never off the top: there it stands over the corner mark, which is only decoration.
    body.style.setProperty("--toast-lift", `${foot - Math.max(bottom, height + GAP)}px`);
  };
  const sizes = new ResizeObserver(place);
  sizes.observe(main);
  if (notice) sizes.observe(notice);
  new MutationObserver((all) => {
    for (const { addedNodes } of all)
      for (const node of addedNodes)
        if (node instanceof HTMLElement && node.classList.contains("toast-stack")) sizes.observe(node);
    place();
  }).observe(body, { childList: true });
  addEventListener("resize", place);
}
