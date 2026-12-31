// How a page of one or two cards stands in a window too low for them (/code, /invite, /j): the ways are tried here, best first
// (first-fit.js); css/cards-fit.css, which each of these pages links or loads, lays out the words of the one that fits.
import { firstFit, standsClear } from "./first-fit.js";

/** The typed code's field while its step shows. @returns {HTMLElement | null} */
const typed = () => document.querySelector(".code-step:not([hidden]) .field");

/** The ways to stand, best first. @param {number} width the window's */
function ways(width) {
  // Two cards: the field and its button share a row. One card: its head and its button do.
  const row = typed() ? "line" : "aside";
  if (width < 480) return ["", row, `${row} small`];
  if (width < 660) return ["", "between", `between ${row}`, `between ${row} small`];
  // Side by side the cards are 680 wide: under 920 they would meet Back and Help, so the controls shrink first.
  return ["", row, width < 920 ? `${row} small` : `${row} beside`, `${row} beside small`];
}

/**
 * @param {HTMLElement} card the first card, which may turn into a dead end's
 * @param {number} least what the field keeps, px: the longest code, whole, in the size it is set in
 * @returns {() => void} stands the page as the window allows; for the page to run whenever its cards change
 */
export function cardFit(card, least) {
  const { body } = document;
  const fits = () => {
    const width = typed()?.offsetWidth;
    return (
      standsClear(/** @type {HTMLElement[]} */ ([...document.querySelectorAll(".bar > a")])) &&
      (!width || width >= least)
    );
  };
  const arrange = () => {
    // A dead end stands by its own sheet (message.css).
    if (card.matches(".msg")) {
      body.dataset.fit = "";
      return;
    }
    firstFit(body, ways(innerWidth), fits);
    // A phone too narrow for any way keeps the first and scrolls.
    if (innerWidth < 480 && !fits()) body.dataset.fit = "";
  };
  addEventListener("resize", arrange);
  return arrange;
}
