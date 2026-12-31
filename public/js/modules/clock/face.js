// What both of the clock's views show of a state at one moment: its sides' names, readings and marks.
/** @import {State} from "./rules.js" */
import { ariaFlag, setText } from "../../core/ui.js";
import { leftOf, reading } from "../kit/clock.js";
import { over } from "./rules.js";

const NAMES = { chess: ["White", "Black"], timer: ["Timer"], stopwatch: ["Stopwatch"] };

/**
 * One entry per side. A timer past its time counts up behind a "+"; a chess clock's fallen side stands at 0.
 * @param {State} s @param {number} now
 */
export function sides(s, now) {
  const flag = over(s, now);
  return s.clock.left.map((_, side) => {
    const left = leftOf(s.clock, side, now);
    const out = flag === side;
    let time = reading(left);
    if (out && s.face === "chess") time = reading(0);
    else if (out && left <= -1000) time = `+${time}`;
    const add = (s.add[side] ?? 0) / 1000;
    return {
      name: NAMES[s.face][side] ?? "",
      time,
      out,
      /** Whose clock runs, or would with Start. */
      turn: s.turn === side,
      runs: s.clock.on === side,
      note: out ? "Time" : add ? `+${add} s a move` : "",
    };
  });
}

/**
 * A side on show: its words, and on its box the marks the sheet draws.
 * @param {{box: HTMLElement, name: HTMLElement, figure: HTMLElement, note: HTMLElement}} part
 * @param {ReturnType<typeof sides>[number]} side @param {boolean} many whether there is another side to tell it from
 */
export function put({ box, name, figure, note }, side, many) {
  // One side alone has nothing to be told apart from: its file says what it is, and no mark picks it out.
  setText(name, many ? side.name : "");
  setText(figure, side.time);
  // More letters than "10:00" or "0:09" leave less room for each.
  figure.toggleAttribute("data-long", side.time.length > 5);
  // Empty beside a side that has one it keeps its line, so both stand level.
  setText(note, side.note || (many ? "\u200b" : ""));
  box.toggleAttribute("data-wait", many && !side.turn);
  box.toggleAttribute("data-run", many && side.runs);
  box.toggleAttribute("data-over", side.out);
  ariaFlag(box, "aria-current", side.runs);
}

/** Whether a reading on the page still changes by itself. @param {State} s @param {number} now */
export const moving = (s, now) => s.clock.on !== null && !(s.face === "chess" && over(s, now) !== null);
