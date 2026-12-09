// Toasts in one stack in the top layer, newest nearest the screen's edge, three at most (the oldest gives way). Each is a
// row: a glyph tile, a title and a line, and one action at the end. A plain one goes after 5 s, one with an action after
// 8 s (or `ms`), or on a tap; the pointer or focus resting on it pauses its clock, and when it leaves with focus inside
// (an action was pressed, or its time came while focus rested there), focus goes back to where it was before it entered.
// A toast showing, passed again, stays as it is; so does one with no action whose title and line match one showing.
// The title is the event; the line says what (a count, or the one item's name, which ellipsizes in the middle) or the
// fix. One live region that outlives every toast announces it; an error
// interrupts. The upload pill (pill.js) joins the same stack.
/** @import {IconPart} from "../types.js" */

import { splitName } from "../shared/formats.js";
import { ICONS } from "./icons.js";
import { icon } from "./svg.js";

const PLAIN_MS = 5000;
const ACTION_MS = 8000;
const MAX = 3;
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
 * `tappedAway` runs when a tap dismisses it, never when it times out or another takes its place. `label` is its accessible
 * name when the words on it are not all it says. `icon` is the tile's glyph, from the icon modules. `named`: the line is
 * a file name, so a long one ends in its extension and gives way in the middle. `replaces`: the toast this one answers
 * (Undone answers its Moved to Trash), which leaves as this one comes, so the two never stand together.
 * @typedef {{title: string, body: string, named?: boolean, tone?: keyof typeof TONE_ICON, icon?: IconPart[], label?: string, ms?: number, action?: {label: string, run: () => void}, tappedAway?: () => void, replaces?: object}} Toast
 */

/** The page's document; this file is type-checked without the DOM library, as the tests import its types. @type {any} */
const g = globalThis;

/** @type {any} */
let stack = null;
/** The toasts showing, oldest first. @type {{t: Toast, leave: () => void}[]} */
const shown = [];
/** @type {any} */
let live;
/** What had focus before it moved into the stack. @type {any} */
let back = null;

/** An open modal dialog makes the page under it inert, toast included, so the stack shows inside the dialog. */
const home = () => g.document.querySelector("dialog[open]") ?? g.document.body;

/** Moves the stack to where it can be pressed; a sheet calls it as it opens and closes. */
export function liftToast() {
  if (!stack) return;
  // append moves the node, and a move hides a shown popover, so showPopover goes after it.
  home().append(stack);
  stack.showPopover();
}

function lane() {
  if (!stack) {
    stack = g.document.createElement("div");
    stack.className = "toast-stack";
    stack.popover = "manual";
    liftToast();
  }
  return stack;
}

/** Puts a part (the upload pill) in the stack, nearest the edge. @param {any} node */
export function joinStack(node) {
  lane().append(node);
}

/** Takes a part out of the stack; an empty stack goes. @param {any} node */
export function leaveStack(node) {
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

/** Hands focus back as the toast that holds it goes. @param {any} made */
function giveBack(made) {
  if (!made.contains(g.document.activeElement)) return;
  if (back?.isConnected) back.focus();
  back = null;
}

/** @param {Toast} t */
export function toast(t) {
  if (t.replaces) shown.find((s) => s.t === t.replaces)?.leave();
  if (shown.some((s) => s.t === t || (!t.action && !s.t.action && s.t.title === t.title && s.t.body === t.body)))
    return;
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
      ["head", head],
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
    button.addEventListener("click", action.run);
    made.append(button);
  }
  const ms = t.ms ?? (action ? ACTION_MS : PLAIN_MS);
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let gone = false;
  // The clock runs only while neither the pointer nor focus rests on the toast.
  let hovered = false;
  let focused = false;
  const entry = {
    t,
    leave() {
      if (gone) return;
      gone = true;
      clearTimeout(timer);
      shown.splice(shown.indexOf(entry), 1);
      giveBack(made);
      made.classList.add("out");
      setTimeout(() => leaveStack(made), OUT_MS);
    },
  };
  const run = () => {
    clearTimeout(timer);
    if (ms && !gone && !hovered && !focused) timer = setTimeout(entry.leave, ms);
  };
  made.addEventListener("click", () => {
    entry.leave();
    t.tappedAway?.();
  });
  made.addEventListener("pointerenter", () => {
    hovered = true;
    run();
  });
  made.addEventListener("pointerleave", () => {
    hovered = false;
    run();
  });
  made.addEventListener("focusin", (/** @type {any} */ e) => {
    if (!stack?.contains(e.relatedTarget)) back = e.relatedTarget;
    focused = true;
    run();
  });
  made.addEventListener("focusout", (/** @type {any} */ e) => {
    if (made.contains(e.relatedTarget)) return;
    focused = false;
    run();
  });
  while (shown.length >= MAX) shown[0]?.leave();
  shown.push(entry);
  lane().append(made);
  run();
  announce(t.label ?? [title, body].filter(Boolean).join(". "), tone === "error");
}
