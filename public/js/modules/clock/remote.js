// The clock on the phone: the sides are the press buttons; below them start, pause, a minute more and own times.
/** @import {View} from "../view.js" */
/** @import {State, Act} from "./rules.js" */
import { again } from "../../core/module-again.js";
import { el, setText, show } from "../../core/ui.js";
import { bell } from "../kit/bell.js";
import { button, side } from "../kit/parts.js";
import { ticking } from "../kit/tick.js";
import { moving, put, sides } from "./face.js";
import { MOST } from "./rules.js";

/** A number field with its word over it. @param {string} label @param {number} max */
function field(label, max) {
  const input = el("input", {
    class: "field",
    type: "number",
    inputmode: "numeric",
    min: "0",
    max: String(max),
    step: "1",
  });
  return { node: el("label", {}, [el("span", {}, [label]), input]), input };
}

/** @param {number[]} list @param {number} least @param {number} most */
const bad = (list, least, most) => list.some((n) => !Number.isInteger(n) || n < least || n > most);

/** Typed, and not yet what the clock holds. @param {HTMLInputElement} i */
const changed = (i) => i.dataset.was !== undefined && Number(i.value) !== Number(i.dataset.was);

/** A field shows what the clock holds, unless the owner has typed in it since. @param {HTMLInputElement} i @param {number} n */
function hold(i, n) {
  if (!changed(i)) i.value = String(n);
  i.dataset.was = String(n);
}

/** @type {View<State, Act>} */
export default {
  mount(host, io) {
    /** @type {State | undefined} */
    let state;
    /** The face and sides the parts were built for. */
    let built = "";
    let rang = false;
    const sound = bell();

    const big = el("div", { class: "clock-sides" });
    // A typed time goes first; one the clock cannot take starts nothing.
    const start = button(
      "Start",
      () => {
        if (state?.clock.on !== null) return io.act({ do: "pause" });
        const go = (/** @type {boolean} */ took) => took && io.act({ do: "start" });
        const ready = settle();
        if (ready === true) go(ready);
        else if (ready) void ready.then(go);
      },
      { kind: "primary" },
    );
    const more = el("div", { class: "mod-row" });
    const other = button("Other Side", () => io.act({ do: "other" }));
    const next = again("New Clock", io);
    const mute = button("Bell Off", () => {
      sound.toggle();
      setText(mute, sound.on ? "Bell On" : "Bell Off");
    });
    // In a session the page takes the first into its own row, the second behind More (core/remote-module.js).
    start.dataset.often = "";
    mute.dataset.rare = "";
    mute.dataset.icon = "bell";
    const form = el("div", { class: "clock-own mod-card" });
    const wrong = el("p", { class: "mod-note" });
    const own = el("details", {}, [el("summary", { class: "btn secondary" }, ["Own Times"]), form]);
    const root = el("div", { class: "clock-remote" }, [
      big,
      el("div", { class: "clock-keys" }, [el("div", { class: "mod-row" }, [other, start, next.node, mute]), more, own]),
    ]);
    host.append(root);

    /** @type {(ReturnType<typeof side> & {box: HTMLButtonElement})[]} */
    let parts = [];
    /** Per side: minutes, seconds and, on a chess clock, the seconds added. @type {HTMLInputElement[][]} */
    let fields = [];

    const inputs = () => fields.flat();
    const typed = () => inputs().some(changed);
    /** The form on its way to the clock. @type {Promise<boolean> | null} */
    let going = null;

    /** Sets the clock to the form. False: refused, or not heard, and what was typed stays. */
    function send() {
      const values = fields.map((f) => f.map((i) => Number(i.value)));
      const time = values.map((v) => Number(v[0]) * 60 + Number(v[1]));
      const add = values.flatMap((v) => v.slice(2));
      const refused = bad(time, 1, MOST.time)
        ? "Give each side a time"
        : bad(add, 0, MOST.add)
          ? "Added seconds go up to 600"
          : "";
      setText(wrong, refused);
      if (refused) {
        own.open = true;
        io.say(refused);
        return false;
      }
      // Folded as it goes; a timer has no added seconds, and rules.js wants one per side or none.
      own.open = false;
      const act = /** @type {Act} */ (add.length ? { do: "set", time, add } : { do: "set", time });
      going = new Promise((done) => io.act(act, done)).then((heard) => {
        going = null;
        // A running clock ignores the act, as it does Set Times, and the answer is still "heard".
        const took = !!heard && state?.clock.on === null;
        if (took) {
          // What went is the clock's now, however the clock writes it.
          for (const i of inputs()) delete i.dataset.was;
          fill(/** @type {State} */ (state));
        }
        return took;
      });
      return going;
    }

    /** Only a form the owner has typed in goes: an untouched one would set the clock back. */
    const settle = () => going ?? (typed() ? send() : true);

    /** @param {State} s */
    function build(s) {
      const chess = s.face === "chess";
      parts = s.clock.left.map((_, i) => {
        const box = button("", () => chess && io.act({ do: "press", side: i }));
        box.classList.add("clock-press");
        return side(box);
      });
      // A chess clock's sides are pressed too, the other faces are only read.
      big.dataset.shows = chess ? "all" : "face";
      big.replaceChildren(...parts.map((p) => p.box));
      const names = sides(s, io.now()).map((side) => side.name);
      more.replaceChildren(
        ...(s.face === "stopwatch"
          ? []
          : names.map((name, side) =>
              button(chess ? `+1 Minute ${name}` : "+1 Minute", () => io.act({ do: "more", side })),
            )),
      );
      show(other, chess);
      show(mute, s.face !== "stopwatch");
      show(own, s.face !== "stopwatch");
      fields = [];
      form.replaceChildren();
      if (s.face === "stopwatch") return;
      for (const name of names) {
        const min = field("Minutes", MOST.time / 60);
        const sec = field("Seconds", 59);
        const add = chess ? field("Added a Move", MOST.add) : null;
        fields.push([min.input, sec.input, ...(add ? [add.input] : [])]);
        form.append(el("fieldset", {}, [el("legend", {}, [name]), min.node, sec.node, ...(add ? [add.node] : [])]));
      }
      // White: Start is the dark one, and takes the typed times with it.
      form.append(wrong, button("Set Times", send));
    }

    /** The fields show what the clock holds. @param {State} s */
    function fill(s) {
      for (const [side, f] of fields.entries()) {
        const added = (s.add[side] ?? 0) / 1000;
        // An added second was put on before move one.
        const whole = Math.max(0, Math.ceil((s.clock.left[side] ?? 0) / 1000) - added);
        const shown = [Math.floor(whole / 60), whole % 60, added];
        for (const [at, input] of f.entries()) hold(input, Number(shown[at]));
      }
    }

    const paint = () => {
      if (!state) return false;
      const now = io.now();
      const all = sides(state, now);
      all.forEach((one, i) => {
        const part = parts[i];
        if (!part) return;
        put(part, one, all.length > 1);
        part.box.disabled = !(state?.face === "chess" && one.runs && !one.out);
      });
      const out = all.some((one) => one.out);
      // No button that does nothing: a fallen chess clock neither runs on nor changes sides, and a timer past its time
      // can be paused but not started again.
      const fallen = out && state.face === "chess";
      const ended = fallen || (out && state.clock.on === null);
      show(start, !ended);
      next.show(ended);
      show(other, state.face === "chess" && !fallen);
      if (out && !rang) {
        sound.ring();
        io.say("Time");
      }
      rang = out;
      return moving(state, now);
    };
    const tick = ticking(paint);

    return {
      draw(seen) {
        state = seen;
        const kind = `${seen.face} ${seen.clock.left.length}`;
        if (kind !== built) {
          built = kind;
          build(seen);
        }
        const running = seen.clock.on !== null;
        setText(start, running ? "Pause" : "Start");
        fill(seen);
        if (!typed()) setText(wrong, "");
        show(own, seen.face !== "stopwatch" && !running);
        tick.run();
      },
      settle,
      stop() {
        settle();
        tick.stop();
      },
    };
  },
};
