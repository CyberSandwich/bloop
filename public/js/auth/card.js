// The sign-in card's movement, loaded after first paint or by the first tap (signin.js), so the first paint carries none of
// it: a change of view grows or shrinks the card from its middle, what is new fades in and the switch's tint slides; a
// button's words change as one goes out and the other comes in; the notice rises. Reduced motion (still.js): every call
// ends in the same state at once. The one place that also reads a computed style to fit a button's words.
import { SIGNIN } from "../core/copy-signin.js";
import { styled } from "../core/lazy.js";
import { crossfade, fade, timing, tint, tintAt } from "../core/motion.js";
import { still } from "../core/still.js";
import { rowOf } from "../core/toast.js";
import { byId } from "../core/ui.js";

/** The sheet this file moves by; signin.js waits for it before it uses anything here. */
export const ready = styled("/css/signin-motion.css");

/** The morph's clock (signin.css). */
const morph = () => timing("--dur-morph", "--ease-morph");
/** How far the old words travel as the new come in, px. */
const WAY = 10;
/** The notice's rise, and how far under its own height it starts. */
const RISE = "calc(100% + 24px)";
/** Lucide's ticket, the invite-only notice's glyph. @type {import("../types.js").IconPart[]} */
const TICKET = [
  "M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z",
  "M13 5v2",
  "M13 17v2",
  "M13 11v2",
];
/** The notices by what stands in them: their words and tone. */
const NOTICES = /** @type {const} */ ({
  invite: [SIGNIN.inviteOnly, "info"],
  cookies: [SIGNIN.noCookies, "warning"],
  oidc: [SIGNIN.oidcFailed, "warning"],
});
/** Shorter words for a button too narrow for its own, longest first. @type {Record<string, string[]>} */
const SHORT = {
  "Log In with a Passkey": ["Passkey"],
  "Email a Code": ["Email Code", "Code"],
  "Join the Waitlist": ["Join"],
};

/** What the card shows now, each part with its width: what is new, or has changed its width, fades in. @param {Element} main */
const shown = (main) =>
  new Map(
    [...main.querySelectorAll("#email-form :is(.field, .btn, .small)")]
      .filter((it) => /** @type {HTMLElement} */ (it).offsetWidth)
      .map((it) => [it, /** @type {HTMLElement} */ (it).offsetWidth]),
  );
/** The card's change of height under way. @type {Animation | null} */
let growing = null;
/** The buttons' widths, watched so their words fit as the window changes. @type {ResizeObserver | undefined} */
let sizes;

/**
 * Changes the card, which grows or shrinks to its new height from its middle, carrying the switch over it; the switch's tint
 * slides to `tab`, the side that was pressed. A change midway goes on from where the card is.
 * @param {HTMLElement} main @param {() => void} change @param {HTMLElement} [tab]
 */
export function hold(main, change, tab) {
  // With its foot margin and padding, which hold the notice's room: so the form has its room all the way.
  const size = () => {
    const { marginBottom, paddingBottom } = getComputedStyle(main);
    return { height: `${main.offsetHeight}px`, marginBottom, paddingBottom };
  };
  const tabs = /** @type {HTMLElement} */ (main.querySelector(".tabs"));
  const [from, had, was] = [size(), shown(main), tintAt(tabs, tabs.querySelector('[aria-pressed="true"]'))];
  growing?.cancel();
  change();
  const to = size();
  // The switch rides the card's growth, so the old rect (read before it) is higher or lower than the new tab's by the card's
  // change: the tint starts on the new tab's row, and travels along the switch only.
  const at = tab?.getBoundingClientRect();
  tint(
    tab ?? null,
    was && at && { left: was.left, width: was.width, top: at.top, height: at.height },
    tabs,
    "",
    morph(),
  );
  mascot?.makeWay();
  if (still()) return;
  for (const [it, width] of shown(main))
    if (had.get(it) !== width) fade(/** @type {HTMLElement} */ (it), false, morph());
  main.classList.add("is-moving");
  const run = main.animate([from, to], morph());
  growing = run;
  run.finished.then(
    () => {
      main.classList.remove("is-moving");
      mascot?.makeWay();
    },
    () => {},
  );
}

/** The mark: it floats in beside the card, rests, and gives way to what the card becomes. @type {ReturnType<typeof import("../core/mascot.js").mount> | null} */
let mascot = null;
/** @param {HTMLElement} main */
export async function floatMark(main) {
  const { mount } = await import("../core/mascot.js");
  await styled("/css/mascot.css");
  mascot = mount(byId("mascot"), {
    // The card, and the notice where one stands: the mark never rests over either.
    things: () => [main, byId("notice").firstElementChild].flatMap((it) => (it ? [{ el: it }] : [])),
    changing: () => main.classList.contains("is-moving"),
  });
  mascot.enter();
}

/** A button's own face: its icon and words. @param {Element} btn */
const wordsOf = (btn) => /** @type {HTMLElement} */ (btn.querySelector(".face")?.lastElementChild);

/**
 * Gives every button the widest face it has room for: icon and words, the words, shorter words, the icon alone. Side by
 * side, all lose their icons together. The words in full are the button's name (`aria-label`) once they are shortened.
 * @param {Element} main
 */
export function dress(main) {
  const buttons = [...main.querySelectorAll("#email-form > .btn")].filter(
    (it) => /** @type {HTMLElement} */ (it).offsetWidth,
  );
  /** @param {Element} btn @param {boolean} glyph @param {string} text */
  const draw = (btn, glyph, text) => {
    btn.classList.toggle("no-icon", !glyph);
    wordsOf(btn).textContent = text;
  };
  for (const btn of buttons) {
    sizes ??= new ResizeObserver(() => dress(main));
    sizes.observe(btn);
    const full = btn.getAttribute("aria-label") ?? wordsOf(btn).textContent ?? "";
    const style = getComputedStyle(btn);
    const room = btn.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
    /** What the face asks for now: its icon and the gap after it, and its words (an svg has no offsetWidth). */
    const need = () =>
      [...btn.children].reduce((sum, it) => sum + it.getBoundingClientRect().width, 0) +
      (btn.classList.contains("no-icon") ? 0 : Number.parseFloat(style.columnGap));
    /** @type {[boolean, string][]} */
    const faces = [
      [true, full],
      [false, full],
      ...(SHORT[full] ?? []).map((text) => /** @type {[boolean, string]} */ ([false, text])),
      [true, ""],
    ];
    // The last, the icon alone, stays when nothing wider fits.
    for (const [glyph, text] of faces) {
      draw(btn, glyph, text);
      if (need() <= room) break;
    }
    if (wordsOf(btn).textContent === full) btn.removeAttribute("aria-label");
    else btn.setAttribute("aria-label", full);
  }
  const row = (/** @type {Element} */ a, /** @type {Element} */ b) =>
    Math.abs(a.getBoundingClientRect().top - b.getBoundingClientRect().top) < 2;
  for (const btn of buttons)
    if (
      !btn.classList.contains("no-icon") &&
      buttons.some((other) => other.classList.contains("no-icon") && row(other, btn))
    )
      draw(btn, false, wordsOf(btn).textContent ?? "");
}

/**
 * A button's words change: the old go out and the new come in, over each other in the face's one grid cell.
 * @param {HTMLElement} btn @param {string} text
 */
export function swap(btn, text) {
  const was = wordsOf(btn);
  if (was.textContent === text) return;
  if (still()) was.textContent = text;
  else {
    const now = document.createElement("span");
    now.textContent = text;
    /** @type {HTMLElement} */ (was.parentElement).append(now);
    crossfade([now], [was], WAY);
  }
  const main = btn.closest("main");
  if (main) dress(main);
}

/**
 * The notice stands in the page, or goes: a toast row (core/toast.js) that stays, rising in after the card has moved and
 * sinking out of its way. What shows already is left alone.
 * @param {HTMLElement} host @param {keyof typeof NOTICES | null} key
 */
export function notice(host, key) {
  const old = host.querySelector(".toast:not(.out)");
  if (old && /** @type {HTMLElement} */ (old).dataset.key === key) return;
  if (old) {
    old.classList.add("out");
    /** @type {HTMLElement} */ (old).inert = true;
    const gone = () => old.remove();
    if (still()) gone();
    else
      old
        .animate({ opacity: [1, 0], translate: ["0 0", `0 ${RISE}`] }, { ...morph(), duration: 240, fill: "forwards" })
        .finished.then(gone, gone);
  }
  if (!key) return;
  const [[title, body], tone] = NOTICES[key];
  const row = rowOf({ title, body, tone, ...(tone === "info" ? { icon: TICKET } : {}) });
  row.dataset.key = key;
  host.append(row);
  if (!still())
    row.animate(
      { opacity: [0, 1], translate: [`0 ${RISE}`, "0 0"] },
      { ...morph(), duration: 520, delay: 90, fill: "backwards" },
    );
}
