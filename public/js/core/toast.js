// One toast at a time: a title and a line, in the top layer. A plain one goes after 5 s, one with an action after 8 s
// (or `ms`), or on a tap; the pointer or focus resting on it pauses the clock, and when it leaves with focus inside (an
// action was pressed, or its time came while focus rested there), focus goes back to where it was before it entered. The
// toast showing, passed again, stays as it is. One live region that outlives every toast announces it; an error
// interrupts.

const PLAIN_MS = 5000;
const ACTION_MS = 8000;
/** The exit animation's length: base.css --dur-out (a test pins them equal; reading the token costs every page). */
const OUT_MS = 200;

/** `tappedAway` runs when a tap dismisses it, never when it times out or another takes its place. `label` is its accessible name when the words on it are not all it says. @typedef {{title: string, body: string, label?: string, error?: boolean, ms?: number, action?: {label: string, run: () => void}, tappedAway?: () => void}} Toast */

/** The page's document; this file is type-checked without the DOM library, as the tests import its types. @type {any} */
const g = globalThis;

/** @type {any} */
let node = null;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;
/** @type {Toast | null} */
let last = null;
/** @type {any} */
let live;
/** What had focus before it moved into the toast showing. @type {any} */
let back = null;

/** An open modal dialog makes the page under it inert, toast included, so a toast shows inside the dialog. */
const home = () => g.document.querySelector("dialog[open]") ?? g.document.body;

/** Moves the toast showing to where it can be pressed; a sheet calls it as it opens and closes. */
export function liftToast() {
  if (!node) return;
  // append moves the node, and a move hides a shown popover, so showPopover goes after it.
  home().append(node);
  node.showPopover();
}

/** @param {string} text @param {boolean} error */
function announce(text, error) {
  live ??= Object.assign(g.document.createElement("div"), { className: "toast-live", role: "status" });
  live.ariaLive = error ? "assertive" : "polite";
  if (live.parentNode !== home() || !live.isConnected) home().append(live);
  live.textContent = text;
}

/** Hands focus back as the toast that holds it goes. @param {any} made */
function giveBack(made) {
  if (made.contains(g.document.activeElement) && back?.isConnected) back.focus();
  back = null;
}

/** @param {any} made */
function remove(made) {
  clearTimeout(timer);
  giveBack(made);
  made.remove();
  if (node === made) node = null;
}

/** @param {any} made */
function dismiss(made) {
  giveBack(made);
  made.classList.add("out");
  clearTimeout(timer);
  timer = setTimeout(() => remove(made), OUT_MS);
}

/** Takes `t` away if it is the toast showing: its Undo is gone. @param {Toast} t */
export function dismissToast(t) {
  if (node && t === last) dismiss(node);
}

/** @param {Toast} t */
export function toast(t) {
  if (node && t === last) return;
  last = t;
  if (node) remove(node);
  const { title, body, action } = t;
  const make = (/** @type {string} */ tag) => g.document.createElement(tag);
  const made = make("div");
  made.className = "toast glass";
  made.popover = "manual";
  if (t.label) made.setAttribute("aria-label", t.label);
  const head = make("strong");
  head.textContent = title;
  const line = make("span");
  line.textContent = body;
  made.append(head, line);
  if (action) {
    const button = make("button");
    button.className = "btn secondary";
    button.textContent = action.label;
    button.addEventListener("click", action.run);
    made.append(button);
  }
  made.addEventListener("click", () => {
    dismiss(made);
    t.tappedAway?.();
  });
  const ms = t.ms ?? (action ? ACTION_MS : PLAIN_MS);
  // The clock runs only while neither the pointer nor focus rests on the toast.
  let hovered = false;
  let focused = false;
  const run = () => {
    clearTimeout(timer);
    if (ms && !hovered && !focused) timer = setTimeout(() => dismiss(made), ms);
  };
  made.addEventListener("pointerenter", () => {
    hovered = true;
    run();
  });
  made.addEventListener("pointerleave", () => {
    hovered = false;
    run();
  });
  made.addEventListener("focusin", (/** @type {any} */ e) => {
    if (!made.contains(e.relatedTarget)) back = e.relatedTarget;
    focused = true;
    run();
  });
  made.addEventListener("focusout", (/** @type {any} */ e) => {
    if (made.contains(e.relatedTarget)) return;
    focused = false;
    run();
  });
  node = made;
  liftToast();
  run();
  announce(t.label ?? [title, body].filter(Boolean).join(". "), !!t.error);
}
