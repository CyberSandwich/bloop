// The file row the library, the phone's chooser and Admin's lists share (files.css), its tick box over its picture.

import { ICONS } from "./icons.js";
import { rowText } from "./name.js";
import { el, icon } from "./ui.js";

/**
 * The file row: the picture slot (`pic`, its attributes: the library's is the row's checkbox) showing `picture` under the
 * tick box, then the name (head and tail, for the middle ellipsis) over `line`. `lead` comes first (an indent, a loader
 * under the face), `end` after the words (columns, a more button, a row's own tools). A row that cannot be ticked
 * (`tick` false: still sending, refused) has no box.
 * @param {{tag?: "div" | "label" | "a" | "button", attrs?: Record<string, string>, cls?: (string | false)[], lead?: Node[],
 *   pic?: Record<string, string>, picture: Node[], name: string, ext?: string, line: Node | null, end?: Node[], tick?: boolean}} o
 */
export function fileRow({
  tag = "div",
  attrs = {},
  cls = [],
  lead = [],
  pic = {},
  picture,
  name,
  ext,
  line,
  end = [],
  tick = true,
}) {
  return el(tag, { ...attrs, class: ["row fm-row", ...cls].filter(Boolean).join(" ") }, [
    ...lead,
    el("span", { ...pic, class: "fm-pic" }, [
      ...picture,
      ...(tick ? [el("span", { class: "fm-box" }, [icon(ICONS.check)])] : []),
    ]),
    rowText(name, line, " fm-name", ext),
    ...end,
  ]);
}

/**
 * A row shaped as a file's with a glyph in an outlined tile and no tick: Add Files (an empty folder's, the phone's list's
 * last), a load that failed, no matches.
 * @param {{tag: "div" | "button" | "p", attrs: Record<string, string>, glyph: Element, label: string, line?: string, lead?: Node[]}} o
 */
export const stubRow = ({ tag, attrs, glyph, label, line, lead = [] }) =>
  el(tag, { ...attrs, class: "row fm-add" }, [
    ...lead,
    el("span", { class: "fm-pic" }, [el("span", { class: "thumb fm-add-tile" }, [glyph])]),
    rowText(label, line ? el("span", { class: "small" }, [line]) : null, " fm-name"),
  ]);

/**
 * A run of selected file rows reads as one block: each row is told whether the row above and the row below are in its
 * run, in the order the rows stand on screen.
 * @param {Element[]} rows
 */
export function joinRuns(rows) {
  const sel = (/** @type {Element | undefined} */ r) => !!r?.classList.contains("is-sel");
  rows.forEach((r, i) => {
    r.classList.toggle("is-join-up", sel(r) && sel(rows[i - 1]));
    r.classList.toggle("is-join-down", sel(r) && sel(rows[i + 1]));
  });
}
