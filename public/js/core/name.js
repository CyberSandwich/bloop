// A file's name as every page draws it: its extension in gray (components.css `.name-ext`).
import { splitExt } from "../shared/formats.js";
import { splitName } from "./split-name.js";
import { el } from "./ui.js";

/**
 * @param {string} name a whole name, or the end of one
 * @param {string} [own] the file's own extension, as one no format has is known by it alone (`.zip`; a link's `.uk` is none)
 * @returns {(Node | string)[]}
 */
export function nameParts(name, own) {
  const [stem, ext] =
    own && name.toLowerCase().endsWith(`.${own}`)
      ? [name.slice(0, -own.length - 1), name.slice(-own.length - 1)]
      : splitExt(name);
  return ext ? [stem, el("span", { class: "name-ext" }, [ext])] : [name];
}

/**
 * A file row's words (file-rows.js): the name (its stem and its tail, for the middle ellipsis; `.head` is a card's) over a
 * line. @param {string} name @param {Node | null} line @param {string} [look] more of the name's classes
 * @param {string} [ext] the file's own extension
 */
export function rowText(name, line, look = "", ext = "") {
  const [head, tail] = splitName(name);
  return el("span", { class: "row-text" }, [
    el("span", { class: `row-name${look}` }, [
      el("span", { class: "stem" }, tail ? [head] : nameParts(head, ext)),
      el("span", { class: "tail" }, [el("bdi", { dir: "ltr" }, nameParts(tail, ext))]),
    ]),
    ...(line ? [line] : []),
  ]);
}
