// How /signin's card stands in a low window, or a very narrow one (signin.js loads this there and runs it with every change of the
// window or the card). The sheet knows the window; only the page knows what the card holds, so the ways it can stand are tried
// here, best first (core/first-fit.js), and the words of the one that fits are what css/signin-low.css lays out. Then the buttons
// of a row take the widest face they all fit.
import { clearOf, firstFit } from "../core/first-fit.js";
import { styled } from "../core/sheet.js";
import { byId } from "../core/ui.js";
import { plates, UPRIGHT } from "./plates.js";

/** The sheets the ways are drawn by; signin.js waits for them. */
export const ready = Promise.all([styled("/css/head.css"), styled("/css/signin-low.css")]);

const main = byId("main");
const { body } = document;
// A challenge that asks for a tap makes the card higher (core/turnstile.js).
new MutationObserver(arrange).observe(byId("captcha"), { attributeFilter: ["class"] });

/** @param {string} selector */
const has = (selector) => Boolean(body.querySelector(selector));
/** @param {Element} it */
const drawn = (it) => it.getClientRects().length > 0;
/** @param {string} query */
const asks = (query) => matchMedia(query).matches;

/** The frame has 44 px buttons (signin-low.css "Small"): there what shares a row always does, or the lower window would show the taller card. */
const LOW = "(max-height: 239.98px) and (min-width: 480px)";

/** Words that add up: each way is the one before and one thing more. @param {string[]} words */
const each = (words) =>
  words.map((_, i) =>
    words
      .slice(0, i + 1)
      .join(" ")
      .trim(),
  );

/**
 * The ways the page can stand now, best first.
 * @param {number} width the window's
 */
function ways(width) {
  const wide = width >= 660;
  const level = width >= 480;
  const low = asks(LOW);
  if (width < 320 || !asks("(max-height: 549.98px)")) return [""];
  if (body.dataset.step === "form") {
    const words = ["", "row"];
    if (!level) return each(words);
    words.push("pair");
    const noted = has("#notice > .head:not(.out)");
    // Why Sign Up is closed is such a head too, on the card.
    if (noted || !byId("closed-ways").hidden) words.push("note-small");
    if (body.dataset.side === "in" && has(".providers"))
      words.push(has("#password") && width < 1100 ? "aside" : "left");
    const all = each(words);
    // In the lowest windows its words keep to a row each (signin-motion.css), which beside the card takes 700 px.
    const beside = wide && (width >= 700 || !asks("(max-height: 240.98px)"));
    if (noted) words.push(beside ? "note-left" : "note-top");
    return low ? each(words).slice(all.length - 1) : each(words);
  }
  // Buttons alone stand on one card, as a dialog; a field stands on its own, under the head's or at its right.
  if (!has(".code-box")) {
    if (!wide) return ["", "between", "between row"];
    const beside = width < 920 ? "beside between" : "beside";
    return asks(UPRIGHT) ? [`${beside} row`] : low ? [beside, `${beside} row`] : ["", "row", beside, `${beside} row`];
  }
  if (wide) {
    const beside = width < 920 ? "row close beside between" : "row close beside";
    return low
      ? [`${beside} line`]
      : ["", "row", "row close", "row close tight", beside, `${beside} tight`, `${beside} tight line`];
  }
  if (!level) return ["", "row", "row close", "row close tight", "row close tight one"];
  const last = "row close between tight line";
  return low
    ? [last, `${last} one`]
    : ["", "row", "row close", "row close between", "row close between tight", last, `${last} one`];
}

/** How near the card may come to Back and Help. */
const CLEAR = 8;
/** What a field keeps for its words. */
const TYPED = 120;

/** Whether all of it stands in the window: nothing to scroll, the card clear of Back and Help, room to type. */
function fits() {
  plates();
  const page = document.documentElement;
  if (page.scrollHeight > page.clientHeight) return false;
  const parts = [main, ...main.querySelectorAll(".tabs")].filter(drawn).map((it) => it.getBoundingClientRect());
  if (!clearOf(parts, body.querySelectorAll(".bar > .framed"), CLEAR)) return false;
  return [...main.querySelectorAll(".field")].every(
    (it) => !drawn(it) || /** @type {HTMLElement} */ (it).offsetWidth >= TYPED,
  );
}

/** Shorter words, where a row has no room for a button's own. @type {Record<string, string>} */
const SHORT = {
  "Use Passkey": "Passkey",
  "Use Password": "Password",
  "Email a Code": "Email Code",
  "Join the Waitlist": "Join",
};
const FACES = ["", "words", "short", "glyph"];
/** A button's words, the last to come where one goes out as another comes in (auth/card.js swap). @param {Element} btn */
const wordsOf = (btn) => /** @type {HTMLElement} */ (btn.querySelector(".face")?.lastElementChild);

/** @param {HTMLElement} btn @param {string} face */
function wear(btn, face) {
  const words = wordsOf(btn);
  const full = btn.getAttribute("aria-label") ?? words.textContent ?? "";
  // One with no icon keeps its words.
  btn.dataset.face = face === "glyph" && !btn.querySelector(".icon") ? "short" : face;
  words.textContent = (face === "short" && SHORT[full]) || full;
  if (words.textContent === full) btn.removeAttribute("aria-label");
  else btn.setAttribute("aria-label", full);
}

/** Whether a button holds its face between its paddings; the words are not rounded, the box is. @param {HTMLElement} btn */
function roomy(btn) {
  const { paddingLeft, paddingRight, columnGap } = getComputedStyle(btn);
  const shown = [...btn.children].filter((it) => drawn(it) && getComputedStyle(it).position !== "absolute");
  const need = shown.reduce((sum, it) => sum + it.getBoundingClientRect().width, 0);
  const gaps = (shown.length - 1) * Number.parseFloat(columnGap);
  return need + gaps <= 1 + btn.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight);
}

/** Every row of buttons steps down together, so no row mixes words and icons. */
function faces() {
  /** @type {Map<number, HTMLElement[]>} */
  const rows = new Map();
  const buttons = /** @type {HTMLElement[]} */ ([...main.querySelectorAll(".ways > .btn")].filter(drawn));
  for (const btn of buttons) wear(btn, "");
  for (const btn of buttons) {
    const top = Math.round(btn.getBoundingClientRect().top);
    rows.set(top, [...(rows.get(top) ?? []), btn]);
  }
  for (const row of rows.values())
    for (const face of FACES) {
      for (const btn of row) wear(btn, face);
      if (row.every(roomy)) break;
    }
}

/** Stands the card as the window and what it holds allow. */
export function arrange() {
  firstFit(body, ways(innerWidth), fits);
  faces();
}
