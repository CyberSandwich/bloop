// A button of the login card and of the steps after it: its icon beside its words, in the face auth/arrange.js shortens; and the
// icons more than one of them wears.
import { el, icon } from "../core/ui.js";

/** @typedef {import("../types.js").IconPart[]} Icon */
/** Lucide's fingerprint, as signin.html draws it. @type {Icon} */
export const FINGERPRINT = [
  "M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4",
  "M14 13.12c0 2.38 0 6.38-1 8.88",
  "M17.29 21.02c.12-.6.43-2.3.5-3.02",
  "M2 12a10 10 0 0 1 18-6",
  "M2 16h.01",
  "M21.8 16c.2-2 .131-5.354 0-6",
  "M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2",
  "M8.65 22c.21-.66.45-1.32.57-2",
  "M9 6.8a6 6 0 0 1 9 5.2v2",
];
/** Lucide's mail. @type {Icon} */
export const MAIL = [
  "m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7",
  ["rect", { x: "2", y: "4", width: "20", height: "16", rx: "2" }],
];
/** Lucide's log-in. @type {Icon} */
export const LOG_IN = ["m10 17 5-5-5-5", "M15 12H3", "M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"];
/** Lucide's rotate-cw. @type {Icon} */
export const AGAIN = ["M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8", "M21 3v5h-5"];

/**
 * @param {string} words @param {Icon | null} mark @param {string} feature @param {boolean} [leads] the one dark button
 * @returns {HTMLButtonElement}
 */
export const way = (words, mark, feature, leads = false) =>
  /** @type {HTMLButtonElement} */ (
    el("button", { class: `btn ${leads ? "primary" : "secondary"}`, type: "button", "data-feature": feature }, [
      ...(mark ? [icon(mark)] : []),
      el("span", { class: "face" }, [el("span", {}, [words])]),
    ])
  );
