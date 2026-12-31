// A step whose modules load as it is reached: where they do not come, its line says so over a Try Again in the step's place, so
// its heading never stands over nothing. The mailed code stays good meanwhile.
import { COPY } from "../core/copy-auth.js";
import { el, setText } from "../core/ui.js";

/**
 * The step's modules, once they are in; null where the step was left meanwhile, as its line is another's by then.
 * @template T
 * @param {() => Promise<T>} load @param {HTMLElement} step @param {HTMLElement} line
 * @returns {Promise<T | null>}
 */
export async function loaded(load, step, line) {
  const said = line.textContent ?? "";
  const again = el("button", { class: "btn primary", type: "button", "data-feature": "step-retry" }, [COPY.tryAgain]);
  for (let first = true; ; first = false) {
    const parts = await load().catch(() => null);
    if (step.hidden || !(first || again.isConnected)) return null;
    setText(line, parts ? said : COPY.offline);
    if (parts) return parts;
    step.replaceChildren(el("div", { class: "actions" }, [again]));
    again.disabled = false;
    await new Promise((tapped) => again.addEventListener("click", tapped, { once: true }));
    again.disabled = true;
  }
}
