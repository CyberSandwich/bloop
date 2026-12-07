// How a chord reads where a key is named (a tooltip, the shortcuts list): the platform's own symbols and order.
/** @import {Chord, Command} from "./commands.js" */

export const isMac = /mac|iphone|ipad/i.test(
  /** @type {any} */ (navigator).userAgentData?.platform ?? navigator.platform,
);

/** @type {Record<string, string>} */
const NAMED = {
  Escape: "Esc",
  Enter: "Enter",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  " ": "Space",
  Delete: "Delete",
};
/** @type {Record<string, string>} */
const NAMED_MAC = { Backspace: "⌫", Enter: "↩" };

/** @param {Chord} chord @param {boolean} [mac] */
export function chordLabel(chord, mac = isMac) {
  const key = (mac ? NAMED_MAC[chord.key] : undefined) ?? NAMED[chord.key] ?? chord.key.toUpperCase();
  // Control, Option, Shift, Command in that order on a Mac, no joiner; Ctrl, Alt, Shift and the key joined by a plus elsewhere.
  if (mac) return `${chord.alt ? "⌥" : ""}${chord.shift ? "⇧" : ""}${chord.mod ? "⌘" : ""}${key}`;
  return [chord.mod && "Ctrl", chord.alt && "Alt", chord.shift && "Shift", key].filter(Boolean).join("+");
}

/** The chord a command shows in its tooltip: the first it has on this platform, or none. @param {Command | undefined} command @param {boolean} [mac] */
export function keyLabel(command, mac = isMac) {
  const chord = command?.keys.find((c) => c.only === undefined || c.only === (mac ? "mac" : "other"));
  return chord ? chordLabel(chord, mac) : "";
}
