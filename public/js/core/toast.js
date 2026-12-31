// Toasts in one stack in the top layer, newest nearest the screen's edge, three at most (the oldest gives way, one that
// goes by itself before one that stays). Each is a
// row: a glyph tile, a title and a line, and one action at the end. A plain one goes after 5 s, one with an action after
// 8 s (or `ms`), or on a tap. A failure with a next step (an action, or a line that says it) stays until it is closed (a
// tap, its close button where it has no action, Escape) or `solved`. The pointer or focus resting on it pauses its clock, and when it leaves with focus inside
// (an action was pressed, or its time came while focus rested there), focus goes back to where it was before it entered.
// A toast showing, passed again, stays as it is; so does one matching one showing in title, line, tone and action's label
// (its new action is the one pressed, and its clock starts over), but a failure that stays comes in anew: the try after it
// failed too, and that has to show. Three at most, two on a phone.
// The title is the event; the line says what (a count, or the one item's name, which ellipsizes in the middle) or the
// fix. One live region that outlives every toast announces it; an error
// interrupts.
/** @import {IconPart} from "../types.js" */

import { afterPaint } from "./after-paint.js";
import { ICONS } from "./icons.js";
import { styled } from "./sheet.js";
import { splitName } from "./split-name.js";
import { icon } from "./svg.js";

/** What a toast over a dialog needs above it. */
const TOAST_ROOM = 80;
const PLAIN_MS = 5000;
const ACTION_MS = 8000;
const PHONE = "(max-width: 639px)";
/** Three at most, two on a phone (the rest would stand off the screen's edge, unseen and still running). */
const max = () => (g.matchMedia?.(PHONE).matches ? 2 : 3);
/** The exit animation's length: base.css --dur-out (a test pins them equal; reading the token costs every page). */
const OUT_MS = 200;

/** The tone's own glyph, when the toast names none. */
const TONE_ICON = /** @satisfies {Record<string, keyof typeof ICONS>} */ ({
  info: "info",
  success: "circle-check",
  warning: "triangle-alert",
  error: "circle-x",
});

/**
 * `tappedAway` runs when a tap dismisses it, never when it times out or another takes its place; `left` runs whenever it goes, by any road. `label` is its accessible
 * name when the words on it are not all it says. `icon` is the tile's glyph, from the icon modules. `named`: the line is
 * a file name, so a long one ends in its extension and gives way in the middle. `replaces`: the toast this one answers
 * (Undone answers its Moved to Trash), which leaves as this one comes, so the two never stand together.
 * @typedef {{title: string, body: string, named?: boolean, tone?: keyof typeof TONE_ICON, icon?: IconPart[], label?: string, ms?: number, action?: {label: string, run: () => void}, tappedAway?: () => void, left?: () => void, replaces?: object}} Toast
 */

/** The page's document; this file is type-checked without the DOM library, as the tests import its types. @type {any} */
const g = globalThis;

/** The toast's own sheet, asked for once, by whoever needs it first. */
export const ready = () => (g.document?.head ? styled("/css/toast.css") : Promise.resolve());
// Nothing on a page's first screen is a toast.
afterPaint(ready);

/** @type {any} */
let stack = null;
/** The toasts showing, oldest first; `run` (re)starts the clock unless the pointer or focus rests on it. @type {{t: Toast, ms: number, hovered: boolean, focused: boolean, run: () => void, leave: () => void}[]} */
const shown = [];
/** @type {any} */
let live;
/** What had focus before it moved into the stack. @type {any} */
let back = null;

/** The open modal dialog, the one on top where a question stands over another: each comes later in the page. */
const topDialog = () => [...g.document.querySelectorAll("dialog:modal")].at(-1);
/** An open modal dialog makes the page under it inert, toast included, so the stack shows inside the dialog. */
const home = () => topDialog() ?? g.document.body;

/** Moves the stack to where it can be pressed; a sheet calls it as it opens and closes. */
export function liftToast() {
  if (!stack) return;
  // append moves the node, and a move hides a shown popover, so showPopover goes after it.
  home().append(stack);
  // Safari before 17 has no popover: the stack's own fixed position stands in.
  stack.showPopover?.();
  // The move drops focus (no focusout is promised) and the pointer's enter is not sent again, so a clock paused by either
  // would never restart.
  for (const s of shown) {
    s.hovered = s.focused = false;
    s.run();
  }
  const dialog = topDialog();
  // One dialog is followed at a time: its size can change under a toast (a line that opens, a list that fills).
  sizes?.disconnect();
  if (!dialog) return;
  if (g.ResizeObserver) {
    sizes = new g.ResizeObserver(() => lift(dialog));
    sizes.observe(dialog);
  }
  lift(dialog);
}

/** @type {any} */
let sizes;

/**
 * The stack stands 8 px above the dialog, where the eye is: over the phone's sheet at the foot, over a card in the window's
 * middle. One as tall as the window leaves no room, and keeps it at the foot. Set on the dialog, so a rule on the stack
 * itself (library-large.css's) still wins.
 * @param {any} dialog
 */
function lift(dialog) {
  const { top = 0, height = 0 } = dialog.getBoundingClientRect?.() ?? {};
  const middle = g.innerHeight / 2;
  if (g.matchMedia?.(PHONE).matches) dialog.style.setProperty("--toast-lift", `${height + 8}px`);
  // By its height, as it may still be moving in.
  else if (Math.abs(top + height / 2 - middle) < 24 && middle - height / 2 > TOAST_ROOM)
    dialog.style.setProperty("--toast-lift", `calc(${middle + height / 2 + 8}px - var(--inset))`);
  else dialog.style.removeProperty("--toast-lift");
}

function lane() {
  if (!stack) {
    stack = g.document.createElement("div");
    stack.className = "toast-stack";
    stack.popover = "manual";
    // One before the page was idle asks for the sheet itself and waits for it: never seen bare.
    const made = stack;
    made.hidden = true;
    void ready().then(() => {
      made.hidden = false;
    });
    liftToast();
  }
  return stack;
}

/** Takes a part out of the stack; an empty stack goes. @param {any} node */
function leaveStack(node) {
  node.remove();
  if (stack && !stack.children.length) {
    stack.remove();
    stack = null;
  }
}

/** @param {string} text @param {boolean} error */
function announce(text, error) {
  live ??= Object.assign(g.document.createElement("div"), { className: "toast-live", role: "status" });
  live.ariaLive = error ? "assertive" : "polite";
  if (live.parentNode !== home() || !live.isConnected) home().append(live);
  live.textContent = text;
}
// The region stands in the page from import, empty: one made in the same tick as its first words is often not announced.
if (g.document?.body) announce("", false);

/** Hands focus back as the toast that holds it goes. @param {any} made */
function giveBack(made) {
  if (!made.contains(g.document.activeElement)) return;
  if (back?.isConnected) back.focus();
  back = null;
}

/**
 * One toast's row, as the stack draws it; no clock, no handlers (the dev gallery lays every toast out with it). The action
 * runs through `current()`, so a repeat that swaps the action in is the one pressed.
 * @param {Toast} t @param {() => Toast} [current]
 */
export function rowOf(t, current = () => t) {
  const { title, body, action } = t;
  const tone = t.tone ?? "info";
  const make = (/** @type {string} */ tag) => g.document.createElement(tag);
  const made = make("div");
  made.className = "toast";
  made.setAttribute("data-tone", tone);
  if (t.label) made.setAttribute("aria-label", t.label);
  const tile = make("span");
  tile.className = "thumb";
  tile.append(icon(t.icon ?? ICONS[TONE_ICON[tone]]));
  const head = make("strong");
  head.textContent = title;
  const line = make("span");
  if (t.named) {
    line.className = "named";
    const [head, tail] = splitName(body);
    for (const [cls, text] of [
      ["stem", head],
      ["tail", tail],
    ]) {
      const part = make("span");
      part.className = cls;
      part.textContent = text;
      line.append(part);
    }
  } else line.textContent = body;
  const words = make("span");
  words.className = "toast-text";
  words.append(head, line);
  const face = make("div");
  face.className = "toast-face glass";
  face.append(tile, words);
  made.append(face);
  if (action) {
    const button = make("button");
    button.className = "btn toast-act glass";
    button.textContent = action.label;
    button.addEventListener("click", () => current().action?.run());
    made.append(button);
  }
  return made;
}

/** How long it lives, in ms; 0 stays. A file's name is no next step. @param {Toast} t */
const lifeOf = (t) =>
  t.ms ?? (t.tone === "error" && (t.action || (t.body && !t.named)) ? 0 : t.action ? ACTION_MS : PLAIN_MS);

/**
 * What a failure asked for has worked, or the page has moved on (no title: every failure that stays, never a question its
 * caller holds open with `ms: 0`, as the step-up does). @param {string} [title]
 */
export function solved(title) {
  for (const s of [...shown]) if (title ? s.t.title === title : !s.ms && s.t.ms === undefined) s.leave();
}

/** What makes two toasts the same one. @param {Toast} t */
const keyOf = (t) => JSON.stringify([t.title, t.body, t.tone ?? "info", t.action?.label]);

/** Takes a toast away, when what it says is over. @param {object} t */
export const untoast = (t) => shown.find((s) => s.t === t)?.leave();

/** @param {Toast} t */
export function toast(t) {
  if (t.replaces) untoast(t.replaces);
  const same = shown.find((s) => s.t === t || keyOf(s.t) === keyOf(t));
  const ms = lifeOf(t);
  if (same && !ms) same.leave();
  else if (same) {
    // The one showing stays; the new action is the one it runs, and its life starts over.
    same.t = t;
    same.run();
    return;
  }
  const { title, body, action } = t;
  const tone = t.tone ?? "info";
  const made = rowOf(t, () => entry.t);
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let gone = false;
  const entry = {
    t,
    ms,
    // The clock runs only while neither the pointer nor focus rests on the toast.
    hovered: false,
    focused: false,
    run() {
      clearTimeout(timer);
      if (ms && !gone && !entry.hovered && !entry.focused) timer = setTimeout(entry.leave, ms);
    },
    leave() {
      if (gone) return;
      gone = true;
      entry.t.left?.();
      clearTimeout(timer);
      shown.splice(shown.indexOf(entry), 1);
      giveBack(made);
      made.classList.add("out");
      setTimeout(() => leaveStack(made), OUT_MS);
    },
  };
  if (!ms && !action) {
    // Its tap is the toast's own.
    const close = g.document.createElement("button");
    close.className = "btn toast-act toast-close glass";
    close.setAttribute("aria-label", "Close");
    close.append(icon(ICONS.x));
    made.append(close);
  }
  made.addEventListener("keydown", (/** @type {any} */ e) => {
    if (e.key !== "Escape") return;
    // Not the sheet's under it.
    e.preventDefault();
    entry.leave();
  });
  made.addEventListener("click", () => {
    entry.leave();
    entry.t.tappedAway?.();
  });
  // Only a mouse rests on a toast: a touch's enter has no leave until the next tap elsewhere.
  made.addEventListener("pointerenter", (/** @type {any} */ e) => {
    if (e.pointerType !== "mouse") return;
    entry.hovered = true;
    entry.run();
  });
  made.addEventListener("pointerleave", (/** @type {any} */ e) => {
    if (e.pointerType !== "mouse") return;
    entry.hovered = false;
    entry.run();
  });
  made.addEventListener("focusin", (/** @type {any} */ e) => {
    if (!stack?.contains(e.relatedTarget)) back = e.relatedTarget;
    entry.focused = true;
    entry.run();
  });
  made.addEventListener("focusout", (/** @type {any} */ e) => {
    if (made.contains(e.relatedTarget)) return;
    entry.focused = false;
    entry.run();
  });
  while (shown.length >= max()) (shown.find((s) => s.ms) ?? shown[0])?.leave();
  shown.push(entry);
  lane().append(made);
  entry.run();
  announce(t.label ?? [title, body].filter(Boolean).join(". "), tone === "error");
}
