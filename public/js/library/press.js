// A press on the page that starts a gesture (pointer.js: a row's long press, an edge, a header, the free room): the module
// is warmed when a pointer reaches such a place and loaded on the press, which it then takes at once.
/** @import {createStore} from "./state.js" */
import { gestureOf } from "./gesture.js";
import { need, warm } from "./regions.js";

/** Wires the presses that start a gesture. @param {ReturnType<typeof createStore>} state */
export function wirePress(state) {
  /** The gestures' module once it is in: a press it takes is handled in the press itself, where a default can still be stopped. @type {{down: (e: PointerEvent) => void} | null | undefined} */
  let pointer;
  /** @param {PointerEvent} e */
  const press = (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    const s = state.get();
    const gesture = gestureOf(target, { phone: s.layout === "phone", trash: s.view === "trash" });
    if (!gesture) return;
    if (e.type !== "pointerdown") return warm("pointer");
    if (pointer) return pointer.down(e);
    let held = true;
    for (const over of ["pointerup", "pointercancel"])
      addEventListener(over, () => (held = false), { capture: true, once: true });
    void need("pointer").then((p) => {
      pointer = p;
      // A press on a row that ended before the module was in is a tap, not a long press.
      if (held || gesture !== "press") p?.down(e);
    });
  };
  document.addEventListener("pointerover", press);
  document.addEventListener("pointerdown", press);
}
