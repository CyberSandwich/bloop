// The poll on its owner's phone: one button leads through a question, from opening the vote to the next one; the questions
// are typed or pasted here as plain lines. No count shows here either before the owner shows it to the room.
/** @import {View} from "../view.js" */
/** @import {Act, Question, Seen} from "./rules.js" */
import { el, setText, show } from "../../core/ui.js";
import { button } from "../kit/parts.js";
import { answerRow } from "./answer.js";
import { linesOf, questionsOf } from "./lines.js";
import rules, { MOST, size } from "./rules.js";

const HINT =
  "The question, then an answer on each line, with * before a right one. An empty line starts the next question.";
const NAMES = { column: "Columns", bar: "Bars", donut: "Ring" };
/** A second tap this soon after the button changed was meant for what it said before. */
const DOUBLE_MS = 500;

/**
 * Of each poll, what stood in the field when its view went and was not taken, in this page's memory: it stands there when
 * the poll is opened again. @type {Record<string, {id: number | null, text: string, why: string} | undefined>}
 */
const unsent = {};

/** @type {View<Seen, Act>} */
export default {
  mount(host, io) {
    /** @type {Seen | null} */
    let seen = null;
    /** Show was tapped with few answers: the next tap means it. */
    let sure = false;
    /** The question being changed, or null for new ones; undefined: nothing is being written. @type {number | null | undefined} */
    let writing;
    /** Each opening and closing of the field: what was sent from it before has no say in it after. */
    let turn = 0;
    /** How many questions stood when the last one sent was answered. */
    let held = 0;
    /** What stood in the field when it opened. */
    let opened = "";
    /** What was typed is on its way: whether all of it was taken. @type {Promise<boolean> | null} */
    let going = null;
    /** The view has left: it hears whether an act arrived, and sees no more what came of it. */
    let gone = false;
    /** The rows in the list. @type {HTMLLIElement[]} */
    let stood = [];

    const place = el("p", { class: "poll-place" });
    const back = button("Previous", () => go(-1));
    const on = button("Next", () => go(1));
    const head = el("div", { class: "poll-head" }, [back, place, on]);
    const text = el("h2", { class: "poll-text" });
    const list = el("ol", { class: "poll-list" });
    const count = el("p", { class: "poll-count" });
    const note = el("p", { class: "poll-note" });
    const anew = () => io.act({ do: "again", vote: (seen?.vote ?? 0) + 1 });
    const again = button("Vote Again", anew);
    const quiet = el("p", { class: "poll-hint" });
    const ask = el("div", { class: "poll-ask mod-plate" }, [text, count, quiet]);
    const reads = el("div", { class: "poll-reads" }, [head, ask, list, note, again]);
    ask.dataset.shows = place.dataset.shows = "face";

    const lines = el("textarea", { class: "field poll-lines", rows: "7", "aria-label": "Questions" });
    const wrong = el("p", { class: "poll-note" });
    const add = button("Add", send, { kind: "primary" });
    const form = el("div", { class: "poll-write" }, [
      lines,
      el("p", { class: "poll-hint" }, [HINT]),
      wrong,
      el("div", { class: "poll-keys" }, [button("Cancel", () => close()), add]),
    ]);

    // In the library's large view Escape closes the view: not over words that were typed.
    form.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || lines.value === opened) return;
      e.preventDefault();
      e.stopPropagation();
    });

    /** Set while the button has just changed. @type {ReturnType<typeof setTimeout> | null} */
    let turned = null;
    /** What it did and for which question: "Next Question" twice in a row is two steps. */
    let meant = "";
    const main = button("", () => turned || step().run(), { kind: "primary" });
    // The page's row takes it (core/remote-module.js); the rest stand behind More.
    main.dataset.often = "";
    const rare = (/** @type {string} */ label, /** @type {string} */ glyph, /** @type {() => void} */ run) => {
      const node = button(label, run);
      node.dataset.rare = "";
      node.dataset.icon = glyph;
      return node;
    };
    const reopen = rare("Open Voting Again", "again", () => io.act({ do: "open" }));
    const more = rare("Add Questions", "add", () => edit(null));
    const change = rare("Edit Question", "edit", () => edit(seen?.id ?? null));
    const drop = rare("Delete Question", "delete", () => seen?.id !== undefined && io.act({ do: "drop", id: seen.id }));
    drop.dataset.danger = "true";
    const many = rare("", "several", () => io.act({ do: "many", on: !seen?.many }));
    const charts = Object.entries(NAMES).map(([name, words]) => ({
      name,
      node: rare(`Show as ${words}`, "chart", () => io.act({ do: "chart", name })),
    }));
    const rares = [reopen, more, change, many, ...charts.map(({ node }) => node), drop];
    host.append(el("div", { class: "poll-remote" }, [reads, form]), main, ...rares);

    /** @param {number} by */
    const go = (by) => io.act({ do: "go", to: (seen?.at ?? 0) + by });

    /** What the one button does now; no label, no button: after the last question nothing is due. */
    function step() {
      const { phase = "none", right = [], told, at = 0, of = 0, few } = seen ?? {};
      if (phase === "none") return { label: "Add Questions", run: () => edit(null) };
      if (phase === "ready") return { label: "Open Voting", run: () => io.act({ do: "open" }) };
      if (phase === "open") return { label: "Close Voting", run: () => io.act({ do: "close" }) };
      if (phase === "closed") {
        const run = () => {
          if (few && !sure) sure = true;
          else io.act({ do: "show", sure });
          paint();
        };
        return { label: sure ? "Show Anyway" : "Show Result", run };
      }
      if (right.length && !told) return { label: "Show Answer", run: () => io.act({ do: "tell" }) };
      if (at + 1 < of) return { label: "Next Question", run: () => go(1) };
      return { label: "", run() {} };
    }

    /** @param {number | null} id */
    function edit(id) {
      delete unsent[io.id];
      writing = id;
      turn += 1;
      add.disabled = false;
      const { text: words = "", options = [], right = [] } = seen ?? {};
      lines.value = id === null ? "" : linesOf({ text: words, options, right });
      opened = lines.value;
      setText(wrong, "");
      // Not "Save": the page's own Save, which writes the file, may stand beside it.
      setText(add, id === null ? "Add" : "Done");
      paint();
      lines.focus();
    }
    function close() {
      delete unsent[io.id];
      writing = undefined;
      turn += 1;
      setText(wrong, "");
      paint();
    }
    /** Why a question was not taken: by the rules, by the line, or by the server alone. @param {Question} q @param {boolean} sent @param {boolean} heard */
    function whyNot({ options }, sent, heard) {
      if (sent && !heard) return "Not added yet, tap Add again";
      if (sent && (options.length || (seen?.of ?? 0) >= MOST.questions)) return "The poll is full";
      if (sent || options.length === 1) return "A question needs two answers";
      const many = options.length > MOST.options || new Set(options).size < options.length;
      return many ? `Up to ${MOST.options} different answers` : "A question is too long";
    }
    function send() {
      going ??= write().finally(() => {
        going = null;
      });
      return going;
    }
    /** Every question that can be sent goes; what was not taken stays in the field, with why. */
    async function write() {
      const id = writing ?? null;
      const all = questionsOf(lines.value, id !== null && id === seen?.id && seen.many);
      if (!all.length) {
        lines.focus();
        return true;
      }
      const mine = turn;
      held = seen?.of ?? 0;
      add.disabled = lines.readOnly = true;
      /** @type {{q: Question, id: number | null, why: string}[]} */
      const left = [];
      await Promise.all(
        all.map(async (q, i) => {
          const at = i ? null : id;
          const act = rules.act({ do: "write", id: at, q });
          const sent = !!act && size(act) <= rules.limits.act;
          const { taken, heard } = sent ? await answered(act, at) : { taken: false, heard: false };
          if (!taken) left[i] = { q, id: at, why: whyNot(q, sent, heard) };
        }),
      );
      lines.readOnly = false;
      if (mine !== turn) return true;
      const rest = left.filter(Boolean);
      if (!rest.length) {
        close();
        return true;
      }
      add.disabled = false;
      writing = rest[0]?.id ?? null;
      lines.value = rest.map(({ q }) => linesOf(q)).join("\n\n");
      setText(wrong, [...new Set(rest.map(({ why }) => why))].join(". "));
      const why = wrong.textContent ?? "";
      unsent[io.id] = { id: writing, text: lines.value, why };
      io.say(why);
      lines.focus();
      return false;
    }
    const settle = () => writing === undefined || lines.value === opened || !lines.value.trim() || send();
    /** Whether a question stands in the poll once the page has its answer: one more, or another in the changed one's place. @param {Act} act @param {number | null} id @returns {Promise<{taken: boolean, heard: boolean}>} */
    const answered = (act, id) =>
      new Promise((done) =>
        io.act(act, (heard) => {
          const { of = 0 } = seen ?? {};
          done({ taken: gone ? heard : id === null ? of > held : seen?.id !== id, heard });
          held = of;
        }),
      );

    function paint() {
      const now = seen;
      if (!now) return;
      const { phase, options = [], right = [], words = [], now: result, n = 0, at, of, typed } = now;
      const writes = writing !== undefined;
      show(form, writes);
      show(reads, !writes);
      const { label } = step();
      show(main, !writes && !!label);
      show(head, of > 1);
      setText(place, `${at + 1} of ${of}`);
      back.disabled = at === 0;
      // Not beside the main button when that goes there too.
      on.disabled = at + 1 >= of || label === "Next Question";
      setText(text, now.text ?? "No Questions Yet");
      setText(quiet, phase === "none" ? "Add them below" : phase === "ready" ? "Not Open Yet" : "");
      ask.toggleAttribute("data-none", phase === "none");
      // Typed words have their Show and Hide here alone.
      list.dataset.shows = typed ? "" : "face";
      const rows = typed
        ? words.map(([word, let_]) => {
            const b = button(let_ ? "Hide" : "Show", () => io.act({ do: "word", word, on: !let_ }));
            b.setAttribute("aria-label", `${let_ ? "Hide" : "Show"} ${word}`);
            return el("li", { class: "poll-answer mod-plate" }, [el("span", { class: "poll-words" }, [word]), b]);
          })
        : options.map((answer, i) =>
            el("li", { class: "poll-answer mod-plate" }, answerRow(answer, i, { right, counts: result?.counts })),
          );
      // A row that reads as before stays, so the button under a finger is not taken away while other words come in.
      for (const [i, row] of rows.entries())
        if (!stood[i]) list.append(row);
        else if (stood[i].textContent !== row.textContent) stood[i].replaceWith(row);
        else rows[i] = stood[i];
      for (const row of stood.slice(rows.length)) row.remove();
      stood = rows;
      setText(count, phase === "none" || phase === "ready" ? "" : `${n} answered`);
      const asks = phase === "closed" && sure && `Only ${n} answered: people may guess who chose what`;
      const waits = typed && phase !== "ready" && words.length && "The result shows only words you tap Show on";
      setText(note, [asks, waits].filter(Boolean).join(". "));
      const means = label + now.id;
      if (meant && meant !== means) {
        if (turned) clearTimeout(turned);
        turned = setTimeout(() => {
          turned = null;
        }, DOUBLE_MS);
      }
      meant = means;
      setText(main, label);
      show(again, phase === "closed" || phase === "shown");
      show(reopen, phase === "closed");
      for (const node of [more, change, drop]) show(node, phase !== "none");
      show(many, phase === "ready" && !typed && right.length < 2);
      setText(many, now.many ? "Allow One Answer" : "Allow Several Answers");
      for (const { name, node } of charts) show(node, phase !== "none" && !typed && name !== now.chart);
    }

    return {
      draw(next) {
        const moved = !seen || seen.id !== next.id || seen.phase !== next.phase || seen.vote !== next.vote;
        if (moved) sure = false;
        const kept = seen ? undefined : unsent[io.id];
        seen = next;
        if (kept) {
          edit(kept.id === next.id ? kept.id : null);
          unsent[io.id] = kept;
          lines.value = kept.text;
          setText(wrong, kept.why);
        }
        paint();
      },
      settle,
      stop() {
        settle();
        gone = true;
      },
    };
  },
};
