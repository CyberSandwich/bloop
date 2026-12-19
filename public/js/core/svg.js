// The glyph drawer, apart from ui.js so core/toast.js (type-checked without the DOM library, as the tests import its types)
// can draw its tile; ui.js re-exports it.

/** The page's document. @type {any} */
const g = globalThis;

const SVG = "http://www.w3.org/2000/svg";

/** A Lucide glyph (24 viewBox, stroke 2) from its child elements in icons.js, as the pages inline it. @param {import("../types.js").IconPart[]} parts @param {boolean} [dir] an arrow or chevron: drawn a step larger */
export function icon(parts, dir = false) {
  const svg = g.document.createElementNS(SVG, "svg");
  for (const [k, v] of Object.entries({
    viewBox: "0 0 24 24",
    width: "24",
    height: "24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    focusable: "false",
    class: dir ? "icon dir" : "icon",
  })) {
    svg.setAttribute(k, v);
  }
  for (const part of parts) {
    const [tag, attrs] = typeof part === "string" ? ["path", { d: part }] : part;
    const child = g.document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) child.setAttribute(k, v);
    svg.append(child);
  }
  return svg;
}
