// The DOM helpers of a page that draws nothing in its first load (join.js, signin.js, code.js); core/ui.js hands them on
// with the rest.
import { isFramed as framed } from "./framing.js";

/** @param {string} id @returns {HTMLElement} */
export function byId(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el;
}

/** @param {HTMLElement} el @param {string} text */
export function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

/** @param {HTMLElement} el @param {boolean} visible */
export function show(el, visible) {
  el.hidden = !visible;
}

// The ring follows a key only: a room screen often has no input of its own (WCAG 2.4.7). `.keyed` on the root gives
// CSS the same rule, for focus a dialog moves on opening. A modifier alone moves nothing (a screenshot's, a Cmd click's).
let keyed = false;
const MODIFIERS = ["Meta", "Control", "Alt", "Shift"];
/** @param {Event} e */
export const isModifier = (e) => MODIFIERS.includes(/** @type {KeyboardEvent} */ (e).key);
for (const t of ["keydown", "pointerdown"])
  addEventListener(
    t,
    (e) => {
      if (isModifier(e)) return;
      keyed = e.type === "keydown";
      document.documentElement.classList.toggle("keyed", keyed);
      document.documentElement.classList.toggle("pressed", !keyed);
    },
    true,
  );

/** Focus to a heading (tabindex="-1") or a row. */
export function focusTitle(/** @type {HTMLElement} */ title) {
  title.focus({ preventScroll: true, focusVisible: keyed });
}

/** A lazy part, or null once it fails or takes longer than `ms`: the page goes on without it. @template T @param {Promise<T>} load @param {number} ms @returns {Promise<T | null>} */
export const within = (load, ms) =>
  Promise.race([load, new Promise((done) => setTimeout(done, ms, null))]).catch(() => null);

/** A page restored from the back-forward cache reloads: its socket and any leave under way are gone. */
export const reloadOnRestore = () => addEventListener("pageshow", (e) => e.persisted && location.reload());

/** True when this page is framed (core/framing.js). */
export const isFramed = () => framed(window);
