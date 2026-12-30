// The session's end, a card under the time it changes, loaded on the first tap on "Ends in"; markup in a.html. It is not
// modal: Stop, End and the pads stay live beside it, and only what it covers is out of reach while it is open.
/** @import {PhoneView} from "../../../src/shared/protocol.ts" */
/** @import {PhonePage} from "../types.js" */
import { clockLabel } from "../shared/date.js";
import { clampLength, fitPresets } from "../shared/length.js";
import { createApi } from "./api.js";
import { refused, styled } from "./lazy.js";
import { closeButton } from "./modal.js";
import { liftToast, solved } from "./toast.js";

const api = createApi();
const sheet = /** @type {HTMLDialogElement} */ (document.getElementById("length"));
const at = /** @type {HTMLInputElement} */ (document.getElementById("length-at"));
const ends = /** @type {HTMLElement} */ (document.getElementById("ends"));
const setButton = /** @type {HTMLButtonElement} */ (sheet.querySelector("button[type=submit]"));
const hint = /** @type {HTMLElement} */ (document.getElementById("length-hint"));
/** What this opening covers, and only that, wakes again at its close. @type {HTMLElement[]} */
let covered = [];
/** The phone page the sheet is open for. @type {PhonePage} */
let page;
/** @type {(view: PhoneView) => void} */
let adopt = () => {};
/** The time rules, loaded with the sheet. @type {typeof import("./length-extra.js")} */
let rules;
/** @type {ReturnType<typeof setInterval> | undefined} */
let tick;

const UNCHANGED = "End Time Unchanged";
const failed = refused(UNCHANGED);
/** A server time on this phone's clock, as HH:MM. @param {number | null | undefined} at */
const clockOf = (at) => (at == null ? "" : clockLabel(at - page.skew));
/** Seconds the server still allows an end to move: it stops at approval plus the cap. */
const room = () => ((page.view?.latestEnd ?? Infinity) - page.skew - Date.now()) / 1000;

const refresh = () => {
  // A disabled control cannot hold focus.
  if (
    !rules.refresh({ set: setButton, hint, at }, room(), clockOf(page.view?.latestEnd)) &&
    document.activeElement === setButton
  )
    at.focus();
};

async function choose(/** @type {number} */ seconds) {
  sheet.close();
  const res = await api.post("/api/session/length", { seconds }, page.pid);
  if (!res.ok) return failed(res.error);
  solved(UNCHANGED);
  const next = res.value;
  // The socket's push is the truth: an older answer (an End meanwhile) is dropped.
  if (next.v > (page.view?.v ?? -1)) adopt(next);
  // The server stops at approval plus the cap: a silent cut would let "6 hours" look accepted.
  rules.capped(next, seconds, clockOf(next.endsAt));
}

sheet.addEventListener("click", (e) => {
  const t = e.target instanceof Element ? e.target : null;
  const chip = t?.closest("[data-minutes]");
  if (chip) choose(clampLength(Number(chip.getAttribute("data-minutes")) * 60, (page.view?.maxMinutes ?? 0) * 60));
  else if (t?.closest("[data-close]")) sheet.close();
  // A phone opens its picker on the tap itself, a desktop browser on this.
  else if (t === at) at.showPicker?.();
});
sheet.querySelector("form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  // The Until path never clamps: out of range posts nothing, and the disabled Set says why. The minute the end already
  // falls in is no change, so the seconds it has left are not cut.
  if (!rules.canSet(at.value, room())) return;
  if (at.value === clockOf(page.view?.endsAt)) sheet.close();
  else choose(rules.secondsUntil(at.value));
});
at.addEventListener("input", refresh);
at.addEventListener("change", refresh);
sheet.addEventListener("close", () => {
  clearInterval(tick);
  for (const part of covered.splice(0)) part.inert = false;
  // Closing gives focus back to what had it before; a button tapped beside the card keeps its own.
  if (!document.activeElement?.closest(".actions, .bubbles")) ends.focus();
});
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && sheet.open && !document.querySelector("dialog:modal")) sheet.close();
});
// A tap beside the card only closes it; on Stop, End or a pad it closes it and does its work.
addEventListener(
  "click",
  (e) => {
    const t = /** @type {Element} */ (e.target);
    if (!sheet.open || sheet.contains(t) || t.closest(".toast-stack, dialog:modal")) return;
    sheet.close();
    if (t.closest(".actions button:not(#ends), .bubbles button")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  },
  true,
);
sheet.querySelector(".sheet-foot")?.prepend(closeButton("Close"));
// It goes when the page hides "Ends in" (an end, an error, a reconnect).
new MutationObserver(() => {
  if (ends.hidden) sheet.close();
}).observe(ends, { attributeFilter: ["hidden"] });

/**
 * Presets within the cap, and the time at the current end on this phone's clock.
 * @param {PhonePage} c
 * @param {(view: PhoneView) => void} onView the phone's view as `POST /api/session/length` answers it
 */
export async function openLength(c, onView) {
  const view = c.view;
  if (!view?.endsAt || ends.hidden) return;
  page = c;
  adopt = onView;
  fitPresets(sheet.querySelector(".chips"), view.maxMinutes);
  at.value = clockOf(view.endsAt);
  [rules] = await Promise.all([import("./length-extra.js"), styled("/css/length.css")]);
  if (ends.hidden || sheet.open) return;
  refresh();
  sheet.show();
  covered = /** @type {HTMLElement[]} */ ([...document.querySelectorAll(".column > :is(.list, .slot, .notes)")]).filter(
    (part) => !part.inert,
  );
  for (const part of covered) part.inert = true;
  liftToast();
  clearInterval(tick);
  tick = setInterval(refresh, 1000);
  document.getElementById("length-h")?.focus();
}
