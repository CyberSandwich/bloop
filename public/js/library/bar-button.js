// A glass bar's button: read from the commands table (its label, its key, whether it applies) and drawn with its fit-step
// class, so every bar that holds the Library's buttons (the dock's, a page's own top row) shows them alike.
/** @import {State} from "./state.js" */

import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { el } from "../core/ui.js";
import { keyLabel } from "./chords.js";
import { CHROME_ICONS } from "./chrome-icons.js";
import { commandById } from "./commands.js";
import { GLYPHS, glyphsOf } from "./glyph.js";
import { sideShown } from "./state.js";
import { orderOf } from "./tree.js";

const glyph = glyphsOf({ ...GLYPHS, ...CHROME_ICONS });

/**
 * @typedef {{id: string, icon?: string, step?: number, apart?: boolean, tone?: "ink" | "rose", only?: "phone" | "desktop"}} Button
 *   `step`: the fit step (1 to STEPS) from which it shows its glyph in place of its label, 0 always; `apart`: its own
 *   bubble; `only`: where it shows (the phone has no column header or hover to hold what a desktop's buttons do)
 */

/** The fit ladder's steps (library-chrome.css writes each). */
const STEPS = 5;

/**
 * Steps a row of bar parts down its fit ladder while its parts overflow it: `fm-fit1`, then `fm-fit2` and on, each step
 * on the row taking its parts' own step classes with it (a button from its `fm-sN` shows its glyph alone, a part from its
 * `fm-gN` goes). Measured on the row, never read off the window, so the order holds whatever the labels' widths.
 * @param {HTMLElement} row
 */
export function fitSteps(row) {
  for (let n = 1; n <= STEPS; n++) row.classList.remove(`fm-fit${n}`);
  for (let n = 1; n <= STEPS && overflows(row); n++) row.classList.add(`fm-fit${n}`);
}

/**
 * Whether a part of `row` reaches past its content's end: into its end padding too, which scrollWidth does not count.
 * @param {HTMLElement} row
 */
function overflows(row) {
  const end = row.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(row).paddingRight);
  return [...row.children].some((k) => k.getBoundingClientRect().right > end + 0.5);
}

/** Everything a button is made from, so it is made again only when one of these changes. @param {Button} b @param {State} s */
export function faceOf(b, s) {
  // With every row selected, Select All becomes the way to let them go.
  const every = b.id === "select-all" && orderOf(s).length > 0 && orderOf(s).every((id) => s.sel.has(id));
  const command = commandById(every ? "clear-selection" : b.id);
  const moving = s.moving?.ids ?? [];
  const name =
    b.id === "side"
      ? sideShown(s)
        ? F.hideSidebar
        : F.showSidebar
      : b.id === "n"
        ? C.moving(
            moving.length,
            moving.some((id) => s.tree?.byId.get(id)?.isFolder),
          )
        : (command?.label ?? "");
  return {
    ...b,
    act: command?.id ?? b.id,
    name,
    tip: C.tip(b.id === "trash" ? C.act.moveToTrash : name, keyLabel(commandById(b.id))),
    off: !command?.when(s, undefined),
    expanded: b.id === "side" ? sideShown(s) : null,
  };
}

/** @param {ReturnType<typeof faceOf>} f */
export function buttonEl(f) {
  if (f.id === "n") return el("span", { class: "fm-n" }, [f.name]);
  const classes = [
    "framed",
    f.tone === "ink" && "fm-ink",
    f.tone === "rose" && "rose",
    f.apart && "fm-apart",
    f.step !== undefined && `fm-s${f.step}`,
  ];
  return el(
    "button",
    {
      type: "button",
      class: classes.filter(Boolean).join(" "),
      "data-act": f.act,
      "aria-label": f.name,
      title: f.tip,
      ...(f.off ? { disabled: "" } : {}),
      ...(f.expanded === null ? {} : { "aria-expanded": String(f.expanded) }),
    },
    [el("span", { class: "fm-lbl" }, [f.name]), ...(f.icon ? [glyph(f.icon)] : [])],
  );
}
