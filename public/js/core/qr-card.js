// The code to scan, the room screen's and a module's (qr-card.css): dark on white with its quiet zone, whole device pixels
// for each module. core/ways.js fits it.
import { qrMatrix, qrPath, qrView } from "./qr.js";
import { svg } from "./svg.js";

/** The tile of the card's head: a code in a camera's frame, as s.html inlines it. @type {import("../types.js").IconPart[]} */
export const SCAN = [
  "M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10",
];

/** @param {Element} [into] the page's own, so its first paint has the card */
export function qrCard(into) {
  const node =
    into ??
    svg("svg", { class: "qr", role: "img", viewBox: "0 0 41 41", "shape-rendering": "crispEdges" }, [svg("path", {})]);
  let modules = 41;
  // The card is measured for 41 modules, whatever the code has: the code fits itself into it.
  const fit = () => {
    const { width } = node.getBoundingClientRect();
    if (width) node.setAttribute("viewBox", qrView(Math.round(width * devicePixelRatio), modules));
  };
  new ResizeObserver(fit).observe(node);
  return {
    node,
    /** @param {string} url @param {string} label what a screen reader says */
    draw(url, label) {
      const matrix = qrMatrix(url);
      modules = matrix.length;
      node.querySelector("path")?.setAttribute("d", qrPath(matrix));
      node.setAttribute("aria-label", label);
      fit();
    },
  };
}
