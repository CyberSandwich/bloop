// The sign-in card's movement, loaded after first paint or by the first tap (signin.js), so the first paint carries none of
// it: a change of view grows or shrinks the card from its middle, what is new fades in and the switch's tint slides; a
// button's words change as one goes out and the other comes in; the notice rises. Reduced motion (still.js): every call
// ends in the same state at once. Where everything stands at the end is signin.js's to say (auth/arrange.js).
import { SIGNIN } from "../core/copy-signin.js";
import { headOf } from "../core/head.js";
import { ICONS } from "../core/icons.js";
import { floatMark as float } from "../core/mark.js";
import { crossfade, fade, timing, tintAt } from "../core/motion.js";
import { styled } from "../core/sheet.js";
import { still } from "../core/still.js";
import { slideFill } from "../core/switch.js";
import { byId } from "../core/ui.js";

/** The sheets this file moves and draws its notice by; signin.js waits for them before it uses anything here. */
export const ready = Promise.all([styled("/css/head.css"), styled("/css/signin-motion.css")]);

export { keepClear } from "../core/toast-place.js";
export { plates } from "./plates.js";

/** The morph's clock (base.css). */
const morph = () => timing("--dur-morph", "--ease-morph");
/** How far the old words travel as the new come in, px. */
const WAY = 10;
/** The notice's rise, and how far under its own height it starts. */
const RISE = "calc(100% + 24px)";
/** Lucide's ticket, the glyph of a closed Sign Up. @type {import("../types.js").IconPart[]} */
const TICKET = [
  "M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z",
  "M13 5v2",
  "M13 17v2",
  "M13 11v2",
];
/** The notices by what stands in them: a reason, or a problem. */
const NOTICES = /** @type {const} */ ({
  off: SIGNIN.inviteOnly,
  full: SIGNIN.signupFull,
  cookies: SIGNIN.noCookies,
  oidc: SIGNIN.oidcFailed,
});

const PARTS = ":is(#email-form, #step) :is(.field, .btn, .closed, .terms-line), .print > .small, #mark, #title, #line";
/** What the card shows now, each part with its width: what is new, or has changed its width, fades in. @param {Element} main */
const shown = (main) =>
  new Map(
    /** @type {HTMLElement[]} */ ([...main.querySelectorAll(PARTS)])
      .filter((it) => it.offsetWidth)
      .map((it) => [it, it.offsetWidth]),
  );
/** The white card itself: where the one round them draws nothing, the first that stands on it. @param {HTMLElement} main @returns {HTMLElement} */
const white = (main) =>
  (main.classList.contains("is-bare") &&
    /** @type {HTMLElement[]} */ ([...main.querySelectorAll(".plate")]).find((it) => it.offsetHeight)) ||
  main;
/** What moves now: the card's height and place, and the notice's. @type {Animation[]} */
let moving = [];
/** Ends what moves, so what is measured next is where it all stands. */
export function settle() {
  for (const run of moving) run.cancel();
  moving = [];
  byId("main").classList.remove("is-moving");
}

/**
 * Changes the card, which grows or shrinks to its new height from its middle, carrying the switch over it, while the notice's
 * room opens or closes under it; the switch's tint slides to `tab`, the side that was pressed. A change midway goes on from
 * where the card is.
 * @param {HTMLElement} main @param {() => void} change @param {HTMLElement} [tab]
 */
export function hold(main, change, tab) {
  const boxes = [main, byId("notice")];
  const sizes = () => boxes.map((it) => it.offsetHeight);
  const tabs = /** @type {HTMLElement} */ (main.querySelector(".tabs"));
  const [from, had, was] = [sizes(), shown(main), tintAt(tabs, tabs.querySelector('[aria-pressed="true"]'))];
  const { step } = document.body.dataset;
  const old = white(main).getBoundingClientRect();
  settle();
  change();
  const to = sizes();
  const card = white(main);
  // On the form one white card becomes the other: two that become one never show it as high as both.
  const same = step === "form" && document.body.dataset.step === step;
  if (same && card === main) from[0] = Math.round(old.height);
  // The switch rides the card's growth, so the old rect (read before it) is higher or lower than the new tab's by the card's
  // change: the tint starts on the new tab's row, and travels along the switch only. Upright (signin.css) it stays where it is.
  const at = tab?.getBoundingClientRect();
  const upright = tabs.offsetHeight > tabs.offsetWidth;
  slideFill(tabs, tab ?? null, was && at && (upright ? was : { ...was, top: at.top, height: at.height }), morph());
  mascot?.makeWay();
  if (still()) return;
  for (const [it, width] of shown(main)) if (had.get(it) !== width) fade(it, false, morph());
  moving = boxes.flatMap((it, i) =>
    from[i] === to[i] ? [] : [it.animate({ height: [`${from[i]}px`, `${to[i]}px`] }, morph())],
  );
  if (same && card !== main)
    moving.push(card.animate({ height: [`${old.height}px`, `${card.offsetHeight}px`] }, morph()));
  // What stands under the card takes its room at once, which moves the card's middle: it sets out from where it was seen.
  main.classList.add("is-moving");
  const off = old.top - card.getBoundingClientRect().top;
  if (Math.abs(off) >= 1) moving.push(main.animate({ translate: [`0 ${off}px`, "0 0"] }, morph()));
  Promise.all(moving.map((run) => run.finished)).then(
    () => {
      main.classList.remove("is-moving");
      mascot?.makeWay();
    },
    () => {},
  );
}

/** The mark: it floats in beside the card, rests, and gives way to what the card becomes. @type {import("../core/mark.js").Mark | null} */
let mascot = null;
/** @param {HTMLElement} main */
export async function floatMark(main) {
  mascot = await float(byId("mascot"), {
    // The card, and the notice where one stands: the mark never rests over either.
    things: () =>
      [main, byId("notice").firstElementChild].flatMap((it) => (it ? [{ el: /** @type {HTMLElement} */ (it) }] : [])),
    changing: () => main.classList.contains("is-moving"),
  });
}

/**
 * A button's words change: the old go out and the new come in, over each other in the face's one grid cell.
 * @param {HTMLElement} btn @param {string} text
 */
export function swap(btn, text) {
  const was = /** @type {HTMLElement} */ (btn.querySelector(".face")?.lastElementChild);
  if (was.textContent === text) return;
  if (still()) was.textContent = text;
  else {
    const now = document.createElement("span");
    now.textContent = text;
    /** @type {HTMLElement} */ (was.parentElement).append(now);
    crossfade([now], [was], WAY);
  }
  btn.removeAttribute("aria-label");
}

/**
 * What stands in the page and stays: a problem under the card, rising in after the card has moved and sinking out of its way,
 * or why Sign Up is closed, on the card and moving with it. What shows already is left alone.
 * @param {HTMLElement} host @param {keyof typeof NOTICES | null} key
 */
export function notice(host, key) {
  const old = /** @type {HTMLElement | null} */ (host.querySelector(".head:not(.out)"));
  if (old?.dataset.key === key) return;
  const inside = Boolean(host.closest("main"));
  if (old && (inside || still())) old.remove();
  else if (old) {
    old.classList.add("out");
    old.inert = true;
    const gone = () => old.remove();
    old
      .animate({ opacity: [1, 0], translate: ["0 0", `0 ${RISE}`] }, { ...morph(), duration: 240, fill: "forwards" })
      .finished.then(gone, gone);
  }
  if (!key) return;
  const [title, line] = NOTICES[key];
  const head = headOf(
    inside ? { mark: TICKET, title, line } : { mark: ICONS["triangle-alert"], title, line, tone: "warning" },
  );
  head.dataset.key = key;
  head.classList.toggle("plate", !inside);
  host.append(head);
  if (!inside && !still())
    head.animate(
      { opacity: [0, 1], translate: [`0 ${RISE}`, "0 0"] },
      { ...morph(), duration: 520, delay: 90, fill: "backwards" },
    );
}
