// The scoreboard on the big screen: a card per team, its points as large as the card allows.
/** @import {View} from "../view.js" */
/** @import {State, Act} from "./rules.js" */
import { el, setText } from "../../core/ui.js";
import { side } from "../kit/parts.js";

/** The letters of a name that one line still holds large enough. */
const ROW = 22;

/** @type {View<State, Act>} */
export default {
  mount(host, io) {
    const grid = el("div", { class: "score-grid" });
    host.append(el("div", { class: "score-stage" }, [grid]));
    /** @type {ReturnType<typeof side>[]} */
    let cards = [];
    /** @type {State | undefined} */
    let last;

    return {
      draw(seen) {
        if (cards.length !== seen.teams.length) {
          cards = seen.teams.map(() => side(el("section"), el("h2")));
          grid.dataset.teams = String(seen.teams.length);
          grid.replaceChildren(...cards.map((card) => card.box));
        }
        // The sheet sizes all names alike, so that the longest stands on one line; past ROW letters it has two, and its
        // longest word is not broken. All of them then keep the room of two, so the points stand level.
        const names = seen.teams.map(({ name }) => name);
        const most = (/** @type {string[]} */ parts) => Math.max(...parts.map((part) => [...part].length));
        const two = most(names) > ROW;
        grid.style.setProperty("--word", `${two ? most(names.join(" ").split(/[\s-]+/)) : most(names)}`);
        grid.style.setProperty("--rows", two ? "2" : "1");
        seen.teams.forEach((team, i) => {
          const card = cards[i];
          if (!card) return;
          setText(card.name, team.name);
          card.name.title = team.name;
          setText(card.figure, String(team.points));
          if (last && last.teams[i]?.points !== team.points) io.say(`${team.name} ${team.points}`);
        });
        last = seen;
      },
      stop() {},
    };
  },
};
