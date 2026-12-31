// What each module wears and is called, in a list, the sidebar and New.
/** @import {IconPart} from "../icon-part.js" */
import { MODULE_ICONS } from "./module-glyphs.js";
import { moduleLook } from "./module-look.js";

/** What each is, under its name. @type {Record<string, string>} */
const WORDS = {
  chess: "Chess Game",
  clock: "Chess Clock",
  stopwatch: "Stopwatch",
  timer: "Countdown Timer",
  scoreboard: "Scoreboard",
  poll: "Multiple Choice Poll",
  quiz: "Multiple Choice Quiz",
  word: "One-Word Poll",
  wheel: "Random Name Picker",
};

/** A clock's face and a poll's kind, read from the file's name while the tree's answer sends neither. @param {string | undefined} id @param {string} name */
const faceOf = (id, name) =>
  (id === "clock" && /stopwatch|timer/i.exec(name)?.[0].toLowerCase()) ||
  (id === "poll" && /quiz|word/i.exec(name)?.[0].toLowerCase()) ||
  (id ?? "");

/** @param {string | undefined} id @param {string} [name] @returns {IconPart[]} */
export const moduleIcon = (id, name = "") => {
  const face = faceOf(id, name);
  return (
    MODULE_ICONS[/** @type {keyof typeof MODULE_ICONS} */ (face === "word" ? "poll" : face)] ?? MODULE_ICONS.module
  );
};
moduleLook.icon = moduleIcon;
moduleLook.words = (id, name) => WORDS[faceOf(id, name)] ?? "Module";
