// The room screen's two ways in, fitted to the room main has (core/ways.js) while a code shows.
import { fitter } from "./core/ways.js";
import { buttons, dom } from "./screen-state.js";

const { main, pane } = dom;
const room = fitter({ root: main, ways: pane, bar: [buttons.back, buttons.here] });

export function fitQr() {
  if (main.dataset.mode === "waiting") return room.fit();
  if (!main.dataset.fit) return;
  main.removeAttribute("data-fit");
  main.removeAttribute("style");
  pane.removeAttribute("style");
}

export const watchRoom = () => void room.watch(fitQr);
