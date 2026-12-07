// The gallery's Mode menu (dev only, under DEV_LOCAL): on a /files state the header's Help link is a Mode button whose
// popout is the row menu itself (core/menu.js, or its sheet on the phone), listing the states a walk switches between.
// stage.js loads this only for a files state; no product module imports it.
/** @import {MenuItem} from "../js/core/menu.js" */
import { C } from "../js/core/copy-files-chrome.js";
import { ICONS } from "../js/core/icons.js";
import { chordLabel } from "../js/library/chords.js";
import { FILES_ICONS } from "../js/library/files-icons.js";
import { store } from "../js/library/files-state.js";
import { MENU_ICONS } from "../js/library/menu-icons.js";

/** The entries, section by section: a state is [id, label]; `fm-` is left off the id. */
const SECTIONS = /** @type {const} */ ([
  [
    ["list", "List"],
    ["open", "Folders Open"],
    ["recents", "Recents"],
    ["deep", "Deep Folder"],
    ["search", "Search"],
    ["empty", "Empty"],
    ["loading", "Loading"],
  ],
  [
    ["selected", "One Selected"],
    ["multi", "Several Ticked"],
    ["select", "Phone Select Mode"],
  ],
  [
    ["large", "Large View"],
    ["large-portrait", "Large Portrait"],
    ["large-text", "Large Text"],
    ["wide-pane", "Wide Pane"],
    ["long", "Long List"],
  ],
  [
    ["move", "Move Mode"],
    ["undo", "Undo Toast"],
    ["rename", "Inline Rename"],
    ["rename-refused", "Rename Refused"],
    ["dialog", "Name Clash"],
    ["clash-many", "Name Clash, Several"],
    ["clash-folder", "Folder Clash, Merge"],
    ["clash-folder-same", "Folder Clash, Replace"],
  ],
  [
    ["menu", "Item Menu"],
    ["keys", "Keyboard Shortcuts"],
  ],
]);

/** Alt+Shift, by physical key: Alt rewrites a letter on a Mac, and Shift a bracket. Nothing in library/ answers Alt+Shift. */
export const CHORDS = {
  open: { key: "M", alt: true, shift: true, code: "KeyM" },
  prev: { key: "[", alt: true, shift: true, code: "BracketLeft" },
  next: { key: "]", alt: true, shift: true, code: "BracketRight" },
};

/** @param {KeyboardEvent} e @returns {keyof typeof CHORDS | undefined} */
export const chordOf = (e) =>
  /** @type {(keyof typeof CHORDS)[]} */ (Object.keys(CHORDS)).find(
    (name) => e.code === CHORDS[name].code && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey,
  );

const ORDER = SECTIONS.flat().map(([id]) => `fm-${id}`);

/** The mode `dir` away, wrapping at either end; from a state outside the list, its first or last. @param {string} id @param {1 | -1} dir */
export const modeBeside = (id, dir) => {
  const at = ORDER.indexOf(id);
  if (at < 0) return (dir > 0 ? ORDER[0] : ORDER.at(-1)) ?? "";
  return ORDER[(at + dir + ORDER.length) % ORDER.length] ?? "";
};

/** The address of another state: the query kept, less what the current state's own address part put there. @param {string} href @param {string} next @param {string} [owned] */
export function addressOf(href, next, owned = "") {
  const url = new URL(href);
  for (const key of new URLSearchParams(owned).keys()) url.searchParams.delete(key);
  url.searchParams.set("state", next);
  return `${url.pathname}${url.search}`;
}

/** Clears what the page saved on this device: its `fm.` and `fm:` keys. @param {Storage} area */
export function resetLayout(area) {
  for (const key of Object.keys(area)) if (/^fm[.:]/.test(key)) area.removeItem(key);
}

/** The menu's entries; `go` switches state, `phone` leaves the chords off (a touch has no keys). @param {{id: string, go: (id: string) => void, reset: () => void, phone?: boolean}} o @returns {(MenuItem | "-")[]} */
export function entries({ id, go, reset, phone = false }) {
  // An icon on each, so the labels line up with the ticked states above them.
  /** @param {string} label @param {import("../js/types.js").IconPart[]} icon @param {() => void} run @param {keyof typeof CHORDS} [chord] @returns {MenuItem} */
  const tool = (label, icon, run, chord) => ({
    label,
    icon,
    run,
    ...(chord && !phone ? { key: chordLabel(CHORDS[chord]) } : {}),
  });
  const modes = SECTIONS.map((section) =>
    section.map(
      ([mode, label]) =>
        /** @type {MenuItem} */ ({
          label,
          icon: ICONS.check,
          checked: `fm-${mode}` === id,
          run: () => go(`fm-${mode}`),
        }),
    ),
  );
  return [
    ...modes.flatMap((section) => [...section, /** @type {const} */ ("-")]),
    tool("Previous Mode", FILES_ICONS["arrow-up"], () => go(modeBeside(id, -1)), "prev"),
    tool("Next Mode", FILES_ICONS["arrow-down"], () => go(modeBeside(id, 1)), "next"),
    tool("Reset Saved Layout", MENU_ICONS["rotate-ccw"], reset),
  ];
}

/** Swaps the Help link for the Mode button and answers the chords. @param {{id: string, search?: string}} state */
export async function mount(state) {
  if (document.readyState === "loading") await new Promise((done) => addEventListener("DOMContentLoaded", done));
  const help = document.getElementById("fm-help");
  if (!help) return;
  // The id stays: the header's phone rules (Help gives way at the narrowest width) name it.
  const button = Object.assign(document.createElement("button"), {
    className: "framed",
    id: "fm-help",
    type: "button",
    textContent: "Mode",
    title: chordLabel(CHORDS.open),
  });
  button.setAttribute("aria-keyshortcuts", "Alt+Shift+M");
  help.replaceWith(button);
  const go = (/** @type {string} */ id) => location.assign(addressOf(location.href, id, state.search));
  const reset = () => {
    resetLayout(localStorage);
    location.reload();
  };
  // The menu owners load on first use: they touch the page as they load.
  const open = async () => {
    const phone = store.get().layout === "phone";
    const items = entries({ id: state.id, go, reset, phone });
    if (phone) (await import("../js/core/menu-sheet.js")).openSheetMenu({ label: "Mode", items, done: C.act.done });
    else (await import("../js/core/menu.js")).openMenu({ opener: button, label: "Mode", items, look: "fm-menu" });
  };
  button.addEventListener("click", open);
  document.addEventListener(
    "keydown",
    (e) => {
      const chord = chordOf(e);
      if (!chord) return;
      e.preventDefault();
      if (chord === "open") open();
      else go(modeBeside(state.id, chord === "next" ? 1 : -1));
    },
    true,
  );
}
