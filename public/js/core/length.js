// The session's end, asked as every question is (core/ask.js), under the time it changes: a few lengths on the shared switch, or
// a time typed, and the line says what comes of it. Nothing changes before Confirm. Loaded on the first tap on "Ends in".
/** @import {PhoneView} from "../../../src/shared/protocol.ts" */
/** @import {PhonePage} from "../types.js" */
import { clockLabel } from "../shared/date.js";
import { clampLength } from "../shared/length.js";
import { createApi } from "./api.js";
import { ask } from "./ask.js";
import { refused, styled } from "./lazy.js";
import { canSet, inWords, secondsUntil, whyNot } from "./length-extra.js";
import { press } from "./switch.js";
import { solved } from "./toast.js";
import { el, setText } from "./ui.js";

await styled("/css/switch.css");

const api = createApi();
const ends = /** @type {HTMLElement} */ (document.getElementById("ends"));
const UNCHANGED = "End Time Unchanged";
const PRESETS = /** @type {const} */ ([
  [30, "30 Min"],
  [60, "1 Hour"],
  [120, "2 Hours"],
]);
/** It is open: a second tap adds none. */
let open = false;

/**
 * @param {PhonePage} c
 * @param {(view: PhoneView) => void} onView the phone's view as `POST /api/session/length` answers it
 */
export async function openLength(c, onView) {
  const max = c.view?.maxMinutes ?? 0;
  if (open || !c.view?.endsAt || ends.hidden) return;
  /** A server time on this phone's clock, as HH:MM. @param {number | null | undefined} at */
  const clockOf = (at) => (at == null ? "" : clockLabel(at - c.skew));
  /** Seconds the server still allows an end to move: it stops at approval plus the cap. */
  const room = () => ((c.view?.latestEnd ?? Infinity) - c.skew - Date.now()) / 1000;
  /** A preset's seconds, as far as there is room. @param {number} minutes */
  const secondsOf = (minutes) => clampLength(Math.min(minutes * 60, room()), max * 60);

  const now = clockOf(c.view.endsAt);
  const at = el("input", { class: "field", type: "time", required: "", "aria-label": "Ends At" });
  at.value = now;
  /** The preset in force; a time typed over it ends that. */
  let preset = 0;
  const sides = PRESETS.filter(([minutes]) => minutes <= max).map(([minutes, label]) => {
    const side = el("button", { class: "tab", type: "button", "aria-pressed": "false" }, [label]);
    side.addEventListener("click", () => {
      preset = minutes;
      press(tabs, side);
      at.value = clockLabel(Date.now() + secondsOf(minutes) * 1000);
      at.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return side;
  });
  const tabs = el("div", { class: "tabs", role: "group", "aria-label": "End the Session In" }, sides);

  /** @type {HTMLElement | null | undefined} */
  let line;
  const say = () => {
    const why = preset ? "" : whyNot(at.value, room(), clockOf(c.view?.latestEnd));
    // Confirm waits for a time that can be set (core/ask.js).
    at.setCustomValidity(why);
    const seconds = preset ? secondsOf(preset) : at.value === now ? endsIn() : secondsUntil(at.value || "0:0");
    const longest = preset && seconds < preset * 60 ? ", the longest a session runs" : `, in ${inWords(seconds)}`;
    if (line) setText(line, why || `Ends at ${at.value}${longest}`);
  };
  const endsIn = () => ((c.view?.endsAt ?? 0) - c.skew - Date.now()) / 1000;
  at.addEventListener("input", (e) => {
    if (e.isTrusted) {
      preset = 0;
      for (const side of sides) side.setAttribute("aria-pressed", "false");
    }
    say();
  });
  // A phone opens its picker on the tap itself, a desktop browser on this.
  at.addEventListener("click", () => at.showPicker?.());

  const gone = new AbortController();
  const answer = ask({
    title: "Change End Time",
    line: " ",
    action: "Confirm",
    fields: [el("div", { class: "fm-pick" }, [...(sides.length ? [tabs] : []), at])],
    light: true,
    signal: gone.signal,
  });
  open = true;
  line = at.closest("dialog")?.querySelector(".fm-msg > p");
  say();
  // The minutes go on, and a time may come too near.
  const tick = setInterval(() => at.dispatchEvent(new Event("input", { bubbles: true })), 1000);
  // It goes when the page hides "Ends in" (an end, an error, a reconnect).
  const watch = new MutationObserver(() => ends.hidden && gone.abort());
  watch.observe(ends, { attributeFilter: ["hidden"] });
  const said = await answer;
  open = false;
  clearInterval(tick);
  watch.disconnect();
  // The minute the end already falls in is no change, so the seconds it has left are not cut.
  if (said === null || (!preset && (at.value === now || !canSet(at.value, room())))) return;
  const seconds = Math.floor(preset ? secondsOf(preset) : secondsUntil(at.value));
  const res = await api.post("/api/session/length", { seconds }, c.pid, true);
  if (!res.ok) return refused(UNCHANGED)(res.error);
  solved(UNCHANGED);
  // The socket's push is the truth: an older answer (an End meanwhile) is dropped.
  if (res.value.v > (c.view?.v ?? -1)) onView(res.value);
}
