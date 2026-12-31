// The one maker of svg elements and the glyph drawer, apart from ui.js so core/toast.js (type-checked without the DOM
// library, as the tests import its types) can draw its tile; ui.js re-exports `icon`.

/** The page's document. @type {any} */
const g = globalThis;

/** @param {string} tag @param {Record<string, string>} attrs @param {unknown[]} [kids] elements */
export function svg(tag, attrs, kids = []) {
  const node = g.document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...kids);
  return node;
}

/** A Lucide glyph (24 viewBox, stroke 2) from its child elements in icons.js, as the pages inline it. @param {import("../types.js").IconPart[]} parts @param {boolean} [dir] an arrow or chevron: drawn a step larger */
export function icon(parts, dir = false) {
  const box = {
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
  };
  return svg(
    "svg",
    box,
    parts.map((part) => (typeof part === "string" ? svg("path", { d: part }) : svg(...part))),
  );
}
