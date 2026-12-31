// The clock on the big screen: a chess clock's two sides, or one time as large as the room allows.
/** @import {View} from "../view.js" */
/** @import {State, Act} from "./rules.js" */
import { el } from "../../core/ui.js";
import { side } from "../kit/parts.js";
import { ticking } from "../kit/tick.js";
import { moving, put, sides } from "./face.js";

/** @type {View<State, Act>} */
export default {
  mount(host, io) {
    const root = el("div", { class: "clock-stage" });
    host.append(root);
    /** @type {ReturnType<typeof side>[]} */
    let parts = [];
    /** @type {State | undefined} */
    let state;
    /** Said once, when the time runs out. */
    let said = false;

    const paint = () => {
      if (!state) return false;
      const now = io.now();
      const all = sides(state, now);
      all.forEach((one, i) => {
        const part = parts[i];
        if (part) put(part, one, all.length > 1);
      });
      const out = all.find((side) => side.out);
      if (out && !said) io.say(all.length > 1 ? `${out.name} is out of time` : "Time");
      said = !!out;
      return moving(state, now);
    };
    const tick = ticking(paint);

    return {
      draw(seen) {
        state = seen;
        if (parts.length !== seen.clock.left.length) {
          parts = seen.clock.left.map(() => side(el("section")));
          root.replaceChildren(...parts.map((part) => part.box));
        }
        tick.run();
      },
      stop: tick.stop,
    };
  },
};
