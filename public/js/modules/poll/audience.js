// The question on the phone of anybody in the room: a choice or a short text, sent by Send alone, and the result once it is
// out. The card says what became of the answer; what keeps one from arriving is the page's to say (join/ask.js).
/** @import {View} from "../view.js" */
/** @import {Seen} from "./rules.js" */
import { el, setText, show } from "../../core/ui.js";
import { SAID_MAX, saidOf } from "../../shared/answer.js";
import { button } from "../kit/parts.js";
import { answerRow } from "./answer.js";

/** `mine`: this phone's answer as it is stored. `sending`: one is on its way. */
/** @typedef {Seen & {mine: number[] | string | null, sending: boolean}} Asked */

/** The quiet line under the question, always one, so that nothing under it moves when voting opens. */
const WAITS = {
  none: "The first one comes soon",
  ready: "Get Ready",
  open: "Vote Now",
  closed: "Voting Is Closed",
  shown: "Voting Is Closed",
};

/** @type {View<Asked, number[] | string>} */
export default {
  mount(host, io) {
    const text = el("h2", { class: "poll-text" });
    const note = el("p", { class: "poll-note" });
    const ask = el("legend", { class: "poll-ask mod-plate" }, [text, note]);
    const list = el("div", { class: "poll-picks" });
    host.append(el("div", { class: "poll-audience" }, [el("fieldset", { class: "poll-form" }, [ask, list])]));
    /** @type {HTMLInputElement[]} */
    let inputs = [];
    /** @type {Asked | null} */
    let last = null;
    let built = "";
    /** The vote the marks on the page belong to, and whether the person has touched them since. */
    let vote = "";
    let touched = false;

    /** What the person has marked or typed; null: nothing that can be sent. */
    const marked = () => {
      if (last?.typed) return saidOf(inputs[0]?.value);
      const picks = inputs.flatMap((input, i) => (input.checked ? [i] : []));
      return picks.length ? picks : null;
    };
    const send = button(
      "Send",
      () => {
        const answer = marked();
        if (answer === null) return;
        touched = false;
        io.act(answer);
      },
      { kind: "primary" },
    );
    // The page's row takes it, so it never scrolls away.
    send.dataset.often = "";
    host.append(send);

    function ready() {
      const answer = marked();
      const { mine = null, sending = false, phase } = last ?? {};
      const same = answer !== null && JSON.stringify(answer) === JSON.stringify(mine);
      setText(send, sending ? "Sending" : mine === null ? "Send" : "Change Answer");
      send.disabled = sending || same || answer === null;
      // The card says "Received"; with nothing more to send the button is not there.
      show(send, phase === "open" && (sending || !same));
    }

    /** @param {Asked} seen */
    function build({ typed, many, options, phase, now, right, mine }) {
      const result = phase === "shown" && !typed ? now : undefined;
      const most = Math.max(1, ...(result?.counts ?? []));
      const row = (/** @type {string} */ words, /** @type {number} */ i) => {
        const input = el("input", { type: many ? "checkbox" : "radio", name: "answer" });
        const face = answerRow(words, i, { right, counts: result?.counts });
        const label = el("label", { class: "poll-answer poll-pick mod-plate" }, [input, ...face]);
        if (result) label.style.setProperty("--part", `${(100 * (result.counts[i] ?? 0)) / most}%`);
        label.toggleAttribute("data-right", !!right?.includes(i));
        return { input, label };
      };
      if (typed) {
        const input = el("input", { type: "text", class: "field", maxlength: `${SAID_MAX}`, autocomplete: "off" });
        input.setAttribute("aria-label", "Your Answer");
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter" && !send.disabled) send.click();
        });
        inputs = [input];
        const hint = el("p", { class: "poll-hint" }, [`Letters, digits and spaces, up to ${SAID_MAX}`]);
        list.replaceChildren(...(phase === "ready" ? [] : [input, hint]));
      } else {
        const rows = options.map(row);
        inputs = rows.map(({ input }) => input);
        list.replaceChildren(...rows.map(({ label }) => label));
      }
      for (const input of inputs) {
        input.disabled = phase !== "open";
        input.addEventListener("input", () => {
          touched = true;
          ready();
        });
      }
      list.toggleAttribute("data-shown", !!result);
      mark(mine);
    }

    /** @param {Asked["mine"]} answer */
    function mark(answer) {
      for (const [i, input] of inputs.entries())
        if (last?.typed) input.value = typeof answer === "string" ? answer : "";
        else input.checked = Array.isArray(answer) && answer.includes(i);
    }

    return {
      draw(seen) {
        const before = marked();
        last = seen;
        const { id, text: words, options, phase, now, right, mine, sending, typed, told } = seen;
        const round = `${id}.${seen.vote}`;
        // Nothing the person marked for another vote counts as an answer to this one.
        if (round !== vote) {
          vote = round;
          touched = false;
        }
        const shape = JSON.stringify([round, words, options, seen.many, phase, now, right]);
        const anew = shape !== built;
        if (anew) {
          built = shape;
          build(seen);
        }
        // What is marked and not yet sent stands while the vote is open.
        if (phase === "open" && (touched || sending)) {
          if (anew) mark(before);
        } else mark(mine);
        setText(text, words ?? "No Questions Yet");
        ask.toggleAttribute("data-none", phase === "none");
        const won = told && JSON.stringify(mine) === JSON.stringify(right);
        const quiz = told ? (won ? "Your answer is right" : "The right answer has a tick") : WAITS[phase];
        const said = phase === "shown" && typed ? "The result is on the Screen" : quiz;
        const quiet = sending ? "Sending" : phase === "open" && mine !== null ? "Received" : said;
        setText(note, quiet);
        io.say(quiet);
        ready();
      },
      stop() {},
    };
  },
};
