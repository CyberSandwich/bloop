// A double tap presses once: its second half never reaches a button that has come under the finger since the first.

/** A tap this soon after another was aimed before the page changed. */
const DOUBLE_MS = 500;

/** Watches the buttons in `root`, whatever takes whose place. A press by a key has no spot and always counts. @param {HTMLElement} root */
export function guardDoubleTap(root) {
  let since = -Infinity;
  /** Where each button stood at the last tap that counted. @type {Map<Element, DOMRect>} */
  let stood = new Map();
  root.addEventListener(
    "click",
    (e) => {
      const button = e.detail ? /** @type {Element} */ (e.target).closest("button") : null;
      if (!button) return;
      const { left = 0, right = 0, top = 0, bottom = 0 } = stood.get(button) ?? {};
      const there = e.clientX >= left && e.clientX < right && e.clientY >= top && e.clientY < bottom;
      if (e.timeStamp - since < DOUBLE_MS && !there) return e.stopPropagation();
      since = e.timeStamp;
      stood = new Map([...root.querySelectorAll("button")].map((b) => [b, b.getBoundingClientRect()]));
    },
    true,
  );
}
