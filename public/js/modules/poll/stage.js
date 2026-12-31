// The poll on the big screen: the question, its answers, how many have answered; then the chart in the answers' place.
/** @import {View} from "../view.js" */
/** @import {Act, Seen} from "./rules.js" */
import { svg } from "../../core/svg.js";
import { el, setText, show } from "../../core/ui.js";
import { chart } from "../charts/index.js";
import { answerRow } from "./answer.js";

/** How small the words may get, of their size, before a very long question is cut. */
const LEAST = 0.3;
const PHASES = {
  none: "The first one comes soon",
  ready: "Get Ready",
  open: "Vote Now",
  closed: "Voting Is Closed",
  shown: "Voting Is Closed",
};

/** @type {View<Seen, Act>} */
export default {
  mount(host, io) {
    const top = el("p", { class: "poll-top" });
    const text = el("h2", { class: "poll-text" });
    const list = el("ol", { class: "poll-options" });
    const picture = svg("svg", { class: "poll-chart" });
    const table = el("table", { class: "sr" });
    const legend = el("p", { class: "poll-legend" });
    const phase = el("p");
    const count = el("p", { class: "poll-count" });
    // The question's card stands at the top from the first moment, so nothing moves when its answers open under it.
    const foot = el("div", { class: "poll-foot" }, [phase, count]);
    const ask = el("div", { class: "poll-ask mod-plate" }, [top, text, foot]);
    // In place of a chart, large: how many answered while no answers are there to be read, or that no word is shown.
    const alone = el("p", { class: "poll-alone" });
    const result = el("div", { class: "poll-result mod-plate" }, [legend, picture, alone]);
    const page = el("div", { class: "poll-page" }, [ask, list, result, table]);
    const root = el("div", { class: "poll-stage" }, [page]);
    host.append(root);
    /** What stands, so that a count alone builds nothing anew. */
    let built = "";
    let charted = "";
    let said = "";
    let over = false;

    /** The largest words that fit. @param {string} name @param {() => boolean} fits */
    function lower(name, fits) {
      for (let size = 1; ; size -= 0.02) {
        root.style.setProperty(name, `${size}`);
        if (size <= LEAST || fits()) return;
      }
    }
    /** The question by its own length alone, so that its card is the same before and after its answers open; then they. */
    function fit() {
      lower("--ask", () => text.offsetHeight <= root.clientHeight * 0.18);
      lower("--fit", () => page.scrollHeight <= page.clientHeight + 1);
    }
    const sized = new ResizeObserver(fit);
    sized.observe(root);

    /** @param {Seen} seen */
    async function picturesOf({ now, was, options, right, chart: name, typed }) {
      /** @param {string} words @param {number} i @returns {[string, number, number?]} */
      const row = (words, i) => {
        const votes = now?.counts[i] ?? 0;
        return was ? [words, votes, was.counts[i] ?? 0] : [words, votes];
      };
      const rows = typed ? (now?.words ?? []) : options.map(row);
      const draw = await chart(typed ? "words" : name);
      if (over) return;
      draw(picture, { counts: rows, right: (right ?? []).map((i) => `${options[i]}`) });
      const head = ["Answer", "Votes", ...(was ? ["Vote Before"] : [])];
      const cells = rows.map(([label, ...numbers], i) => {
        const words = right?.includes(i) ? `${label}, right` : label;
        return [words, ...numbers].map((cell) => el("td", {}, [String(cell)]));
      });
      const heads = head.map((words) => el("th", { scope: "col" }, [words]));
      table.replaceChildren(...[heads, ...cells].map((line) => el("tr", {}, line)));
    }

    return {
      draw(seen) {
        const shown = seen.phase === "shown";
        const { now, was, vote, n } = seen;
        setText(top, seen.of > 1 ? `Question ${seen.at + 1} of ${seen.of}` : "");
        setText(text, seen.text ?? "No Questions Yet");
        setText(phase, PHASES[seen.phase]);
        const answered = seen.phase === "none" || seen.phase === "ready" ? "" : `${n} answered`;
        const large = !shown && seen.typed && answered;
        const bare = shown && seen.typed && !now?.words.length;
        setText(count, large ? "" : answered);
        setText(alone, large || (bare ? "No Words Shown" : ""));
        show(result, shown || !!large);
        show(legend, shown && !!was);
        if (was) {
          const before = el("span", { class: "poll-was" }, [`Vote ${vote - 1}`]);
          legend.replaceChildren(before, el("span", {}, [`Vote ${vote}`]));
        }
        ask.toggleAttribute("data-none", seen.phase === "none");
        picture.toggleAttribute("hidden", !shown || bare);
        const shape = JSON.stringify([seen.text, seen.options, seen.phase, seen.of]);
        if (shape !== built) {
          built = shape;
          list.toggleAttribute("data-many", seen.options.length > 4);
          list.replaceChildren(
            ...seen.options.map((words, i) => el("li", { class: "poll-answer mod-plate" }, answerRow(words, i))),
          );
          show(list, !shown && seen.options.length > 0);
          show(table, shown);
          fit();
        }
        const counts = shown ? JSON.stringify([now, was, seen.right, seen.chart]) : "";
        if (counts !== charted) {
          charted = counts;
          if (shown) picturesOf(seen).catch((error) => console.error("chart did not load", error));
        }
        const words = shown ? "The result is on the Screen" : PHASES[seen.phase];
        if (words !== said) io.say(words);
        said = words;
      },
      stop() {
        over = true;
        sized.disconnect();
      },
    };
  },
};
