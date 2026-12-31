// The one box that warns of a file or a screen: a title, then what follows from it. Its look is asked for with the first
// box, and the words never wait for it.
import { styled } from "./sheet.js";
import { el } from "./ui.js";

/** @param {string} title @param {string[]} lines */
export const warnCard = (title, ...lines) => {
  void styled("/css/warn-card.css");
  return el("div", { class: "warn-card" }, [
    el("p", { class: "warn-title" }, [title]),
    ...lines.map((line) => el("p", { class: "small" }, [line])),
  ]);
};
