// The wheel of names on the phone: the drawn name, Spin and Take Off, the names to paste and those taken off.
/** @import {View} from "../view.js" */
/** @import {State, Act} from "./rules.js" */
import { el, setText, show } from "../../core/ui.js";
import { button } from "../kit/parts.js";
import { BYTES, leftOf, listOf, namesIn, refusal, size, waitOf } from "./rules.js";

const CARD = { class: "wheel-card mod-card" };
/** How long after the last letter, or a paste, the list goes into the game by itself (ms). */
const PAUSE_MS = 1000;

/** Of each wheel, the text its game has not got, in this page's memory: there again when the view is opened again. @type {Record<string, {text?: string | undefined}>} */
const unsent = {};

/**
 * The acts that put a list in place, each small enough to be sent: a long one goes in several. `last` stands in each, and
 * counts from the one that brings its line. @param {Pick<State, "names" | "off" | "last">} list
 */
export function sending({ names, off, last }) {
  let act = { do: /** @type {"set" | "add"} */ ("set"), text: "", off: "", last };
  const acts = [act];
  listOf(names).forEach((name, i) => {
    const text = act.text ? `${act.text}\n${name}` : name;
    if (size({ ...act, text }) < BYTES.act) act.text = text;
    else {
      act = { do: "add", text: name, off: "", last };
      acts.push(act);
    }
    act.off += off[i];
  });
  return acts;
}

/** @type {View<State, Act>} */
export default {
  mount(host, io) {
    const draft = unsent[io.id] ?? {};
    unsent[io.id] = draft;
    /** @type {State | undefined} */
    let state;
    /** The list on its way to the game. @type {Pick<State, "names" | "off" | "last"> | null} */
    let sent = null;
    /** Whether the game took what was last sent. @type {Promise<boolean>} */
    let heard;
    /** What the taken-off rows were built for. */
    let built = "";
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let held;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let pause;

    const name = el("p", { class: "wheel-name" });
    const note = el("p", { class: "mod-note" });
    const spin = button("Spin", async () => (await settle()) && io.act({ do: "spin" }), { kind: "primary" });
    // In a session the page takes it into its own row (core/remote-module.js).
    spin.dataset.often = "";
    const off = button("Take Off", () => state && io.act({ do: "off", i: state.last }));

    const input = el("textarea", {
      class: "field",
      rows: "8",
      "aria-label": "Names",
      placeholder: "One name per line",
    });
    const wrong = el("p", { class: "wheel-wrong" });
    input.value = draft.text ?? "";
    input.addEventListener("input", () => {
      draft.text = input.value;
      later();
      paint();
    });
    const names = el("details", CARD, [el("summary", {}, ["Names"]), input, wrong]);

    const gone = el("summary");
    const rows = el("ul");
    const back = button("Put Back All", () => io.act({ do: "all" }));
    const taken = el("details", CARD, [gone, rows, back]);

    const card = el("div", { ...CARD, "data-shows": "face" }, [name, note]);
    // In one row, so that the first name taken off moves nothing.
    const lists = el("div", { class: "mod-cards" }, [names, taken]);
    host.append(el("div", { class: "wheel-remote" }, [card, el("div", { class: "mod-row" }, [off, spin]), lists]));

    function later() {
      clearTimeout(pause);
      pause = setTimeout(settle, PAUSE_MS);
    }

    /** The names in the field, as a state holds them. */
    const typed = () => namesIn(input.value).join("\n");

    /** Sends the text the game has not got. False: refused, or not heard. @returns {boolean | Promise<boolean>} */
    function settle() {
      const was = draft.text;
      if (!state || was === undefined) return true;
      const text = typed();
      const list = listOf(text);
      const refused = refusal(list) ?? "";
      setText(wrong, refused);
      if (refused) {
        names.open = true;
        io.say(refused);
        return false;
      }
      if (sent?.names === text) return heard;
      // Whoever stays keeps being taken off, or drawn: the same name twice is matched in order.
      const old = sent ?? state;
      const before = listOf(old.names);
      const next = { names: text, off: "", last: -1 };
      list.forEach((one, i) => {
        const at = before.indexOf(one);
        next.off += old.off[at] ?? "0";
        if (at < 0) return;
        before[at] = "";
        if (at === old.last) next.last = i;
      });
      sent = next;
      // The last one's answer: an act that is given up takes those behind it along.
      for (const act of sending(next)) heard = new Promise((done) => io.act(act, done));
      heard = heard.then((took) => {
        if (sent === next) sent = null;
        // Once the view has gone there is no state to look at.
        if (!took || (state && state.names !== text)) return false;
        if (draft.text === was) draft.text = undefined;
        return true;
      });
      return heard;
    }

    function paint() {
      if (!state) return;
      const all = listOf(state.names);
      const left = leftOf(state).length;
      const winner = all[state.last];
      const out = state.off[state.last] === "1";
      // While the big screen turns, the name is not said here either, and a tap would draw nothing or take off a name
      // the room has not seen yet.
      const wait = waitOf(state, io.now());
      clearTimeout(held);
      if (wait) held = setTimeout(paint, wait);
      const text = wait ? "Spinning" : winner || (left ? "Ready" : all.length ? "All Taken Off" : "No Names");
      setText(name, text);
      name.style.setProperty("--word", `${Math.max(...text.split(/[\s-]/).map((s) => s.length))}`);
      setText(note, all.length ? `${out ? "Taken Off. " : ""}${left} of ${all.length} Left` : "Paste them below");
      show(spin, !!left || !!input.value);
      spin.disabled = wait > 0;
      // With nothing to take off it stays, gray, as Undo does: its coming or going would move the wheel over it.
      show(off, !!all.length);
      off.disabled = !winner || out || wait > 0;
    }

    return {
      draw(seen) {
        state = seen;
        // What the network lost goes again. The field is left alone while it says the same names: somebody may be typing.
        if (draft.text === undefined) {
          if (typed() !== seen.names) input.value = seen.names;
        } else if (sent === null) later();
        const key = `${seen.off} ${seen.names}`;
        if (key !== built) {
          built = key;
          // Nothing yet to spin: the field to paste into opens, once, and stays as the owner leaves it.
          if (!seen.names) names.open = true;
          const all = listOf(seen.names);
          const out = all.flatMap((who, i) => (seen.off[i] === "1" ? [{ who, i }] : []));
          setText(gone, `Taken Off (${out.length})`);
          show(taken, out.length > 0);
          rows.replaceChildren(
            ...out.map(({ who, i }) =>
              el("li", {}, [el("span", {}, [who]), button("Put Back", () => io.act({ do: "on", i }))]),
            ),
          );
        }
        paint();
      },
      settle,
      stop() {
        settle();
        clearTimeout(held);
        state = undefined;
      },
    };
  },
};
