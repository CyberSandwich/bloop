// A setting in a row that is on or off: one switch, its knob at the right while it is on (css/account.css `.toggle`).
import { el } from "../core/ui.js";
import { working } from "./cards.js";

/**
 * It turns at once; where `run` answers that nothing changed, it goes back.
 * @param {string} label what is switched @param {string} feature the switch's is this and the value a press asks for
 * @param {[value: string, words: string][]} sides off, then on @param {string} now the value in force
 * @param {(value: string) => Promise<unknown>} run @param {(value: string) => boolean} [shut] a side that can't be taken now
 */
export function sidesOf(label, feature, sides, now, run, shut = () => false) {
  const button = el("button", { class: "toggle", type: "button", role: "switch", "aria-label": label });
  const [off, on] = sides.map(([value]) => value);
  let value = now;
  const other = () => (value === on ? off : on) ?? "";
  const show = () => {
    button.setAttribute("aria-checked", String(value === on));
    button.dataset.feature = `${feature}-${other()}`;
    button.disabled = shut(other());
  };
  show();
  button.addEventListener("click", () =>
    working(
      button,
      async () => {
        const was = value;
        value = other();
        show();
        if (!(await run(value))) value = was;
      },
      true,
    ).then(show),
  );
  return button;
}
