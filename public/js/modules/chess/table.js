// What the big screen and the phone both show of a game of chess: the board, each side with its clock, and in words who
// is to move, the last move and how it ended. The phone puts its buttons below (remote.js).
/** @import {Io} from "../view.js" */
/** @import {Act} from "./rules.js" */
/** @import {Outcome, Seen} from "./result.js" */
import { ariaFlag, el, setText } from "../../core/ui.js";
import { leftOf, reading } from "../kit/clock.js";
import { side } from "../kit/parts.js";
import { ticking } from "../kit/tick.js";
import { board } from "./board.js";
import { outcome, resultText, SIDES } from "./result.js";

/**
 * The room beside the board, and above and below it together, as shares of its edge: what the words and clocks need at
 * least. The second adds up module.css: two clocks 0.24, three gaps 0.06, and on their card the last move 0.08, a headline
 * of two lines 0.12 and the card's own edge 0.04.
 */
const BESIDE = 0.5;
const BELOW = 0.54;
/**
 * What stands beside the board on a phone in a session, in px: the clocks and words in a column, wider beside a
 * laptop's board, or in rows. It only chooses between the two: the board's room is read back.
 */
const COLUMN = 136;
const ROWS = 104;
/** A time with more letters than "59:59" or "0:09.4" has hours: the big screen shows it smaller. */
const SHORT = 6;

/** "12. Nf3" for White, "12... Nf6" for Black. @param {Seen} seen */
const lastMove = ({ count, said }) => `${Math.ceil(count / 2)}.${count % 2 ? "" : ".."} ${said}`;

/** What the room must know now, apart from the clock. @param {Seen} seen @param {Outcome | null} over */
const headline = ({ count, check }, over) =>
  over ? resultText(over) : `${check ? "Check: " : ""}${SIDES[count % 2]} to Move`;

/**
 * @param {HTMLElement} host
 * @param {Io<Act>} io
 * @param {{keys?: HTMLElement, changed?: (seen: Seen, over: Outcome | null, last: HTMLElement) => void}} [phone]
 *   `keys` stand below the words; `changed` after each draw and when the time runs out, `last` the line of the last move
 */
export function table(host, io, { keys, changed } = {}) {
  /** @type {Seen | undefined} */
  let seen;
  let turned = false;
  /** Whether the game was over at the last paint: time runs out without a draw. */
  let wasOver = false;
  let told = "";

  const sides = SIDES.map((name) => {
    const part = side(el("div", { class: "chess-side" }));
    setText(part.name, name);
    return part;
  });
  const head = el("p", { class: "chess-head" });
  const last = el("p", { class: "chess-last" });
  const place = el("div", { class: "chess-place" });
  const root = el("div", { class: "chess-table", ...(keys && { "data-shows": "all" }) }, [
    place,
    ...sides.map(({ box }) => box),
    el("div", { class: "chess-words mod-side" }, [head, last]),
    ...(keys ? [keys] : []),
  ]);
  const squares = board(place, { move: (move) => io.act({ do: "move", move }), still: () => io.still });

  /** The board as large as the room allows, the rest beside it or below: the box is measured, not the window's width. */
  const measure = () => {
    const width = root.clientWidth;
    // What the box is (css/module-box.css): 1, a phone's; 2, one with the room of the big screen, which then looks as the
    // big screen does.
    const phone = !!keys && getComputedStyle(root).getPropertyValue("--fills") === "1";
    root.toggleAttribute("data-stage", !phone);
    const height = root.clientHeight;
    const beside = Math.min(height, phone ? width - Math.max(COLUMN, height * 0.28) : width / (1 + BESIDE));
    const above = Math.min(width, phone ? height - ROWS : height / (1 + BELOW));
    // The board's row is no higher than the board can be, so clocks and words stay close to it.
    root.style.setProperty("--most", `${width}px`);
    const wide = beside > above;
    root.toggleAttribute("data-wide", wide);
    const edge = wide ? beside : phone ? Math.min(width, place.clientHeight) : above;
    // Whole pixels for each square, or fine lines show between them.
    root.style.setProperty("--side", `${Math.floor(edge / 8) * 8}px`);
  };
  const sized = new ResizeObserver(measure);

  /** The board, the words and the marks; not the clocks. @param {Seen} s @param {Outcome | null} over */
  const show = (s, over) => {
    wasOver = !!over;
    const turn = s.count % 2;
    squares.draw({
      place: s.place,
      legal: over ? [] : s.legal,
      last: s.last,
      check: s.check ? (turn ? "k" : "K") : "",
      turned,
    });
    root.toggleAttribute("data-turned", turned);
    sides.forEach(({ box, note }, i) => {
      // As on the chess clock: the side to move is tinted unless its clock is stopped, and the one out of time is red.
      const moves = turn === i;
      const late = moves && over?.by === "time";
      box.toggleAttribute("data-wait", !over && !moves);
      box.toggleAttribute("data-run", !over && moves && s.clock?.on !== null);
      box.toggleAttribute("data-over", late);
      setText(note, late ? "Time" : "");
      ariaFlag(box, "aria-current", !over && moves);
    });
    const now = headline(s, over);
    setText(head, now);
    setText(last, s.count ? lastMove(s) : "");
    const words = s.count ? `${s.said}. ${now}` : now;
    if (told && told !== words) io.say(words);
    told = words;
    changed?.(s, over, last);
  };

  const tick = ticking(() => {
    if (!seen) return false;
    const { clock } = seen;
    const now = io.now();
    const over = outcome(seen, now);
    if (!!over !== wasOver) show(seen, over);
    sides.forEach(({ figure }, i) => {
      const left = clock ? reading(Math.max(0, leftOf(clock, i, now))) : "";
      setText(figure, left);
      figure.toggleAttribute("data-long", left.length > SHORT);
    });
    return !over && !!clock && clock.on !== null;
  });

  host.append(root);
  sized.observe(root);
  // A row beside it that wraps takes from the board.
  sized.observe(place);
  measure();
  return {
    /** @param {Seen} next */
    draw(next) {
      seen = next;
      show(next, outcome(next, io.now()));
      tick.run();
    },
    /** The other side at the bottom. */
    turn() {
      turned = !turned;
      if (seen) show(seen, outcome(seen, io.now()));
    },
    stop() {
      tick.stop();
      sized.disconnect();
      squares.stop();
    },
  };
}
