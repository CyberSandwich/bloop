// The number step (design.md "Phone"): the screen's three numbers as the room screen's own number tiles
// (components.css .num-tile), and the person taps the one the screen shows. A right one confirms the claim; a wrong one
// cancels it server side (PAIR-14), so a second guess never turns three choices into a coin toss. Markup: a.html's
// #pick, whose skeleton tiles hold the boxes until this lands; its state: core/pick.js. Loaded on the state that needs it.
/** @import {PhoneView} from "../../../src/shared/protocol.ts" */
/** @import {PickCtx, PickIo} from "../core/pick.js" */
import { createApi } from "../core/api.js";
import { createPick, LEGEND, SENDING, SLOW } from "../core/pick.js";
import { toast } from "../core/toast.js";
import { el, setText } from "../core/ui.js";

/**
 * Draws the three tiles over the skeleton ones and takes the taps.
 * @param {PickCtx & {view: PhoneView | null, info: {choices: string[] | null} | null}} c
 * @param {PickIo} io
 */
export function mount(c, io) {
  const box = /** @type {HTMLFieldSetElement} */ (document.getElementById("pick"));
  const legend = /** @type {HTMLLegendElement} */ (box.querySelector("legend"));
  const line = /** @type {HTMLElement} */ (box.querySelector(".pick-slow"));
  const polite = /** @type {HTMLElement} */ (document.getElementById("polite"));
  const tiles = (c.view?.choices ?? c.info?.choices ?? []).map(
    (n) =>
      /** @type {HTMLButtonElement} */ (
        el("button", { type: "button", class: "num-tile", "data-n": n }, [el("span", { class: "num" }, [n])])
      ),
  );
  for (const skel of box.querySelectorAll(".skel")) skel.remove();
  const head = /** @type {HTMLElement} */ (box.querySelector(".head"));
  // Short enough for one line on the smallest phone; the legend says it whole.
  const title = head.querySelector("strong");
  if (title) setText(title, "Match the Number");
  // This step has no title to land on, so the reader hears its legend.
  legend.textContent = polite.textContent = LEGEND;
  head.after(...tiles);
  // A live region is in the page, empty, before its words: one shown and filled in the same tick is often not read.
  line.hidden = false;

  const pick = createPick(c, {
    ...io,
    post: (path, body, auth, key) =>
      // Given up, the tiles come back: the same number again has the same key, so it lands once.
      createApi().call("POST", path, { body, auth, headers: { "Idempotency-Key": key }, timeout: 30_000 }),
    // The tapped tile fills ink at once, the other two wait; the legend says it is sending.
    paint: (tapped, slow) => {
      for (const t of tiles) {
        const on = t.dataset.n === tapped;
        t.classList.toggle("is-on", on);
        t.disabled = tapped !== null && !on;
      }
      legend.textContent = tapped === null ? LEGEND : SENDING;
      if (tapped === null) box.removeAttribute("aria-busy");
      else box.setAttribute("aria-busy", "true");
      polite.textContent = tapped && SENDING;
      line.textContent = slow ? SLOW : "";
    },
    toast,
    // Android only; iOS has no web haptic, and none is faked.
    buzz: () => navigator.vibrate?.(12),
    later: (fn, ms) => setTimeout(fn, ms),
    stop: (timer) => clearTimeout(/** @type {number} */ (timer)),
  });
  // The click alone: a press on one number released on another clicks neither, and a wrong pick cannot be undone.
  // `touch-action: manipulation` (phone.css .num-pick) takes the tap delay away.
  box.addEventListener("click", (e) => {
    const t = e.target instanceof Element ? e.target.closest(".num-tile") : null;
    if (t instanceof HTMLButtonElement && !t.disabled && t.dataset.n) void pick(t.dataset.n);
  });
}
