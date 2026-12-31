// Which parts of /signin's card are cards of their own (head.css `.plate`); the one round them then draws nothing (`.is-bare`).
import { byId } from "../core/ui.js";

const main = byId("main");
const [head, form, step, ways] = ["head", "email-form", "step", "ways"].map(byId);

/** The switch stands beside the card (signin-low.css "Upright"). */
export const UPRIGHT = "(max-height: 187.98px) and (min-width: 480px)";

export function plates() {
  const { step: at, side, fit = "" } = document.body.dataset;
  const others = main.querySelector(".providers");
  /** @type {(Element | null | undefined)[]} */
  let apart = [];
  // What a step asks to be typed stands on its own card under its head's; buttons alone share one with it, as in a dialog.
  if (at === "code" && !fit.includes("one")) apart = [head, step];
  else if (at === "form" && side === "in" && others) apart = [ways, others];
  else if (at === "form" && matchMedia(UPRIGHT).matches) apart = [form];
  main.classList.toggle("is-bare", apart.length > 0);
  for (const part of [head, form, step, ways, others]) part?.classList.toggle("plate", apart.includes(part));
}
