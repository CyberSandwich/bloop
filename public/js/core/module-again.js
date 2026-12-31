// A game that is over shows what comes next: the row's dark button starts it anew, as Reset behind More does.
/** @import {Io} from "../modules/view.js" */
import { button } from "../modules/kit/parts.js";
import { show } from "./ui.js";

/** It comes where Pause stood: a tap this soon was meant for that. */
const LATE_MS = 1000;

/** @param {string} label @param {Pick<Io<never>, "reset">} io */
export function again(label, io) {
  let since = 0;
  const node = button(label, () => Date.now() - since > LATE_MS && io.reset?.(), { kind: "primary" });
  node.dataset.often = "";
  node.hidden = true;
  return {
    node,
    /** @param {boolean} over */
    show(over) {
      if (over && node.hidden) since = Date.now();
      show(node, over);
    },
  };
}
