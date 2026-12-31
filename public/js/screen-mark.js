// The mark beside the room screen's cards (css/screen.css), as on every other page of cards. Loaded with the first card.
import { floatMark } from "./core/mark.js";
import { el } from "./core/ui.js";

const host = el("div", { id: "mascot" });
let floats = false;

/** @param {HTMLElement} pane the card @param {boolean} on */
export function beside(pane, on) {
  if (!on) return host.remove();
  if (!host.isConnected) pane.before(host);
  if (floats) return;
  floats = true;
  floatMark(host, { things: () => [{ el: pane }], changing: () => false });
}
