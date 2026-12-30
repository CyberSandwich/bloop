// A step whose modules load as it is reached: where they do not come, its line says so over a Try Again in the step's place, so
// its heading never stands over nothing. The mailed code stays good meanwhile.
import { COPY } from "../core/copy-auth.js";
import { el, setText } from "../core/ui.js";

/**
 * The step's modules, once they are in.
 * @template T
 * @param {() => Promise<T>} load @param {HTMLElement} step @param {HTMLElement} line
 * @returns {Promise<T>}
 */
export async function loaded(load, step, line) {
  const said = line.textContent ?? "";
  for (;;) {
    const parts = await load().catch(() => null);
    setText(line, parts ? said : COPY.offline);
    if (parts) return parts;
    const again = el("button", { class: "btn primary", type: "button", "data-feature": "step-retry" }, [COPY.tryAgain]);
    step.replaceChildren(el("div", { class: "actions" }, [again]));
    await new Promise((tapped) => again.addEventListener("click", tapped, { once: true }));
    again.disabled = true;
  }
}
