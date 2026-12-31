// Where a film on the big screen is: a line on its picture here, dragged to go to another place in it. The picture itself moves
// on the big screen alone, so this counts on from what was last said (core/remote.js timeOf).
import { clock } from "../shared/duration.js";
import { el, setText } from "./ui.js";

/**
 * @param {(seconds: number) => void} go let go there @param {(seconds: number) => void} look passing there, while it is dragged
 */
export function createFilmLine(go, look) {
  const line = el("input", { type: "range", min: "0", step: "0.1", value: "0", "aria-label": "Position" });
  const [now, all] = [el("span"), el("span")];
  const node = el("div", { class: "film-line glass" }, [now, line, all]);
  let held = false;
  const say = () => {
    const seconds = Number(line.value);
    setText(now, clock(seconds));
    line.setAttribute("aria-valuetext", `${clock(seconds)} of ${clock(Number(line.max))}`);
    line.style.setProperty("--done", `${(100 * seconds) / (Number(line.max) || 1)}%`);
  };
  line.addEventListener("input", () => {
    held = true;
    say();
    look(Number(line.value));
  });
  line.addEventListener("change", () => {
    held = false;
    go(Number(line.value));
  });
  // Its drag, press and keys are its own, not the slide's.
  for (const type of ["pointerdown", "click", "keydown"]) node.addEventListener(type, (e) => e.stopPropagation());
  return {
    node,
    /** @param {number} seconds @param {number} length */
    show(seconds, length) {
      if (held) return;
      line.max = String(length);
      line.value = String(Math.min(seconds, length));
      setText(all, clock(length));
      say();
    },
  };
}
