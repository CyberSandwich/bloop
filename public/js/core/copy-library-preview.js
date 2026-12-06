// The library preview sheet's strings: their own file, so they load with the sheet and not with the page.

import { FORMATS, isFormat } from "../shared/formats.js";

/**
 * The preview's font warning (design-surfaces.md "Library"): one, two or three names, else the count.
 * @param {string[]} names
 */
export function fontSentence(names) {
  const tail = "so a close match is used. PowerPoint on the room PC may have";
  if (names.length === 1) return `${names[0]} isn't on bloop's slides, ${tail} it.`;
  const who =
    names.length > 3 ? `${names.length} fonts` : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${who} aren't on bloop's slides, ${tail} them.`;
}

/** "24 slides", "1 page". @param {string} ext @param {number} n */
export const pagesWord = (ext, n) => {
  const key = ext.toLowerCase();
  const unit = isFormat(key) && FORMATS[key].glyph === "deck" ? "slide" : "page";
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
};

/** Under a csv table cut at its cap: "Showing the first 500 rows. Download it to see them all." @param {number} n */
export const rowsCut = (n) => `Showing the first ${n} rows. Download it to see them all.`;

export const P = {
  /** A pptx waiting on its slides: PowerPoint on the room PC opens the file itself. */
  preparingDeck: "Preparing slides. You can still present it in PowerPoint.",
  preparingPages: "Preparing pages. You can still present it.",
  /** A file a screen shows only from its rendition. */
  preparingOther: "Preparing this file. You can present it once it's ready.",
  slow: "This one is taking longer than usual.",
  textCut: "Showing the start of this file. Download it to see the rest.",
};
