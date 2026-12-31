// The scoreboard on the phone: per team its name, to be changed in place, and a button for each step and one back.
/** @import {View} from "../view.js" */
/** @import {State, Act} from "./rules.js" */
import { el, setText } from "../../core/ui.js";
import { button, side } from "../kit/parts.js";
import { MOST } from "./rules.js";

/** @type {View<State, Act>} */
export default {
  mount(host, io) {
    // All the big screen shows and more: it takes that view's place beside it (view.d.ts).
    const root = el("div", { class: "score-remote", "data-shows": "all" });
    host.append(root);
    /** `was`: the team's name as the game has it. @type {{name: HTMLInputElement, figure: HTMLElement, was: string}[]} */
    let cards = [];
    let built = "";
    /** Whether the game took the last name sent. @type {boolean | Promise<boolean>} */
    let sent = true;

    /** Sends the name in a team's field; one not heard stays there. @param {number} i */
    function send(i) {
      const card = /** @type {(typeof cards)[number]} */ (cards[i]);
      const { name } = card;
      const typed = name.value;
      delete name.dataset.draft;
      // An emptied field is no name: the team keeps its own, and the server is not asked to refuse it.
      if (!typed.trim()) {
        name.value = card.was;
        return;
      }
      const mine = new Promise((done) =>
        io.act({ do: "name", team: i, name: typed }, (heard) => {
          if (!heard && !name.dataset.draft) {
            name.value = typed;
            name.dataset.draft = "1";
          }
          done(heard);
        }),
      ).then((heard) => {
        if (sent === mine) sent = true;
        return heard;
      });
      sent = mine;
    }

    /** A phone keeps the focus in a field through a tap on a button, so its `change` may never come. */
    function settle() {
      for (const [i, card] of cards.entries()) if (card.name.dataset.draft) send(i);
      return sent;
    }

    /** @param {State} s */
    function build(s) {
      const made = s.teams.map((team, i) => {
        const name = el("input", {
          class: "field",
          type: "text",
          maxlength: `${MOST.name}`,
          "aria-label": `Team ${i + 1} Name`,
        });
        name.value = team.name;
        // Typed and not yet sent: a draw does not write over it. Once sent, the draw that follows puts the name back.
        name.addEventListener("input", () => (name.dataset.draft = "1"));
        name.addEventListener("change", () => send(i));
        // All white: no team's step matters more than another's.
        const steps = [-1, ...s.steps].map((by) =>
          button(by > 0 ? `+${by}` : `\u2212${-by}`, () => {
            // The point first: a name the server refuses takes what waits behind it along.
            io.act({ do: "add", team: i, by });
            settle();
          }),
        );
        const { box, figure } = side(el("section", { class: "mod-card" }), name);
        box.append(el("div", { class: "mod-row" }, steps));
        return { box, name, figure, was: team.name };
      });
      cards = made;
      root.dataset.teams = `${made.length}`;
      root.toggleAttribute("data-one", s.steps.length === 1);
      root.replaceChildren(...made.map((card) => card.box));
    }

    return {
      draw(seen) {
        const shape = `${seen.teams.length} ${seen.steps.join(" ")}`;
        if (shape !== built) {
          built = shape;
          build(seen);
        }
        seen.teams.forEach((team, i) => {
          const card = cards[i];
          if (!card) return;
          card.was = team.name;
          if (!card.name.dataset.draft) card.name.value = team.name;
          // A field has one line: as large as the whole name allows.
          card.name.style.setProperty("--word", `${team.name.length}`);
          setText(card.figure, `${team.points}`);
        });
      },
      settle,
      stop() {
        settle();
      },
    };
  },
};
