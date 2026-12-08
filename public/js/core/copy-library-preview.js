// The text preview's strings: their own file, so they load with the preview and not with the page.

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
