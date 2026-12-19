// The upload pill's face: a toast's row (core/toast.js, whose stack it joins) with its progress as a ring around the
// glyph tile, and no engine behind it, so the room screen's receiving pill can wear it too.
import { splitName } from "../shared/formats.js";
import { setProgress } from "./loader.js";
import { still } from "./still.js";
import { joinStack, leaveStack } from "./toast.js";
import { el, icon, setText } from "./ui.js";

const LEAVE_MS = 200;

/**
 * @typedef {object} Face
 * @property {string} [title]
 * @property {string} [line]
 * @property {number | null} [fill] 0 to 1; null while there is nothing to show yet
 * @property {import("../types.js").IconPart[] | null} [glyph] the tile's glyph
 * @property {string} [label] the progress ring's name, "Uploading Lecture 5.pptx"
 * @property {boolean} [sheen] the sweep: while bytes move, or while the work is not measurable
 * @property {boolean} [wrap] the title wraps (to two lines) instead of giving way in the middle: it ends in its own words
 * @property {(() => void) | null} [press] the pill is a button (a batch opening its sheet)
 * @property {(Node | string)[]} [slot] the end of the pill: Cancel, an action
 */

/**
 * @param {Face} first
 * @returns {{node: HTMLElement, update: (patch: Face) => void, leave: () => void}}
 */
export function pill(first) {
  const tile = el("span", { class: "thumb up-tile" });
  const ring = el("span", { class: "up-ring", role: "progressbar" }, [tile]);
  const title = el("strong", { class: "up-title" });
  const line = el("span", { class: "up-line" });
  const slot = el("span", { class: "up-slot" });
  const press = el("button", { class: "up-press", type: "button" });
  const node = el("div", { class: "up-pill glass" }, [
    ring,
    el("span", { class: "up-text" }, [title, line]),
    press,
    slot,
  ]);
  /** @type {(() => void) | null} */
  let onPress = null;
  let shownTitle = "";
  /** @type {Face["glyph"]} */
  let shownGlyph;
  /** @type {(Node | string)[]} */
  let shownSlot = [];
  press.addEventListener("click", () => onPress?.());

  /** @param {Face} patch */
  function update(patch) {
    if (patch.title !== undefined && patch.title !== shownTitle) {
      shownTitle = patch.title;
      // A long name ellipsizes in the middle: the head gives way, the end and extension stay.
      const [head, tail] = splitName(patch.title);
      title.replaceChildren(el("span", { class: "head" }, [head]), el("span", { class: "tail" }, [tail]));
      press.setAttribute("aria-label", patch.title);
    }
    if (patch.line !== undefined) setText(line, patch.line);
    if (patch.fill !== undefined) setProgress(ring, patch.fill);
    if (patch.label !== undefined) ring.setAttribute("aria-label", patch.label);
    // Only what changed is touched: a button swapped under a finger between pointerdown and pointerup never clicks.
    if (patch.glyph !== undefined && patch.glyph !== shownGlyph) {
      shownGlyph = patch.glyph;
      tile.replaceChildren(...(patch.glyph ? [icon(patch.glyph)] : []));
    }
    if (patch.sheen !== undefined) node.classList.toggle("moving", patch.sheen);
    if (patch.wrap !== undefined) node.classList.toggle("wrap", patch.wrap);
    if (patch.press !== undefined) {
      onPress = patch.press;
      press.hidden = !patch.press;
    }
    if (patch.slot && !(patch.slot.length === shownSlot.length && patch.slot.every((n, i) => n === shownSlot[i]))) {
      shownSlot = patch.slot;
      slot.replaceChildren(...patch.slot);
    }
  }

  update({ press: null, fill: null, sheen: false, ...first });
  joinStack(node);

  return {
    node,
    update,
    leave() {
      if (still()) return leaveStack(node);
      node.classList.add("out");
      setTimeout(() => leaveStack(node), LEAVE_MS);
    },
  };
}
