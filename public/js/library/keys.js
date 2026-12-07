// The keyboard on the list: the arrows move and extend the selection, left and right open and close a folder in place,
// a typed letter jumps to the next name that starts with it, and the shortcuts list opens. Each is a command (commands.js
// reads the chords), so a key and a tap respect the same `when`.
/** @import {State} from "./files-state.js" */
/** @import {Command} from "./commands.js" */
import { C } from "../core/copy-files-chrome.js";
import { typeahead } from "../core/menu-keys.js";
import { isMac, keyLabel } from "./chords.js";
import { commandList, go, perform, register, select } from "./commands.js";
import { store } from "./files-state.js";
import { orderOf } from "./tree.js";

/**
 * What the shortcuts dialog lists: each command with a chord on this platform, its name and its keys, in table order.
 * @param {boolean} [mac]
 * @returns {{ id: string, label: string, keys: string }[]}
 */
export const shortcuts = (mac = isMac) =>
  commandList()
    .map((c) => ({ id: c.id, label: c.label, keys: keyLabel(c, mac) }))
    .filter((r) => r.keys !== "");

/** The row the keys act on: the one with focus, else none. @param {State} s */
const focused = (s) => (s.focus !== null && orderOf(s).includes(s.focus) ? s.focus : null);

/** Gives the row keyboard focus once it is drawn. @param {string} id */
function focusRow(id) {
  store.set({ focus: id });
  store.flush();
  /** @type {HTMLElement | null} */ (document.querySelector(`.fm-row[data-id="${CSS.escape(id)}"]`))?.focus();
}

/** The row `dir` away from the focused one, the first when none has focus, never past either end. @param {State} s @param {1 | -1} dir */
function neighbor(s, dir) {
  const ids = orderOf(s);
  const at = focused(s);
  return ids[Math.max(0, Math.min(ids.length - 1, (at === null ? -1 : ids.indexOf(at)) + dir))];
}

/** Selects the row, or with `extend` everything between the anchor and it. @param {1 | -1} dir @param {boolean} extend */
function step(dir, extend) {
  const s = store.get();
  const next = neighbor(s, dir);
  if (!next) return;
  if (extend) {
    const ids = orderOf(s);
    const from = ids.indexOf(s.anchor && ids.includes(s.anchor) ? s.anchor : next);
    const to = ids.indexOf(next);
    store.set({ sel: new Set(ids.slice(Math.min(from, to), Math.max(from, to) + 1)), multi: true, focus: next });
  } else select([next]);
  focusRow(next);
}

/** @param {string} id @param {string} label @param {1 | -1} dir @param {boolean} extend @returns {Command} */
const stepper = (id, label, dir, extend) => ({
  id,
  label,
  keys: [{ key: dir > 0 ? "ArrowDown" : "ArrowUp", ...(extend ? { shift: true } : {}) }],
  when: (s) => orderOf(s).length > 0,
  run: () => step(dir, extend),
});

/** The folder the focused row is, when it is one. @param {State} s */
const folderAt = (s) => {
  const id = focused(s);
  const item = id === null ? undefined : s.tree?.byId.get(id);
  return item?.isFolder ? item : undefined;
};

register([
  stepper("next", C.keys.next, 1, false),
  stepper("prev", C.keys.prev, -1, false),
  stepper("extend-next", C.keys.extendNext, 1, true),
  stepper("extend-prev", C.keys.extendPrev, -1, true),
  {
    // Right opens a closed folder in place, and from an open one steps into its first row.
    id: "step-in",
    label: C.keys.stepIn,
    keys: [{ key: "ArrowRight" }],
    when: (s) => folderAt(s) !== undefined,
    run(_arg, host) {
      const s = store.get();
      const folder = folderAt(s);
      if (!folder) return;
      if (!s.open.has(folder.id)) return perform("toggle-open", folder.id, host);
      const ids = orderOf(s);
      const first = ids[ids.indexOf(folder.id) + 1];
      if (first && s.tree?.byId.get(first)?.parent === folder.id) focusRow(first);
    },
  },
  {
    // Left closes an open folder, and from any other row steps out to the folder holding it when that is on the list.
    id: "step-out",
    label: C.keys.stepOut,
    keys: [{ key: "ArrowLeft" }],
    when: (s) => focused(s) !== null,
    run(_arg, host) {
      const s = store.get();
      const [id, folder] = [focused(s), folderAt(s)];
      if (folder && s.open.has(folder.id)) return perform("toggle-open", folder.id, host);
      const parent = id === null ? null : (s.tree?.byId.get(id)?.parent ?? null);
      if (parent !== null && orderOf(s).includes(parent)) {
        select([parent]);
        focusRow(parent);
      }
    },
  },
  {
    id: "up",
    label: C.keys.up,
    keys: [
      { key: "ArrowUp", mod: true, only: "mac" },
      { key: "ArrowUp", alt: true, only: "other" },
    ],
    when: (s) => s.view === "files" && s.folder !== null,
    run: () => go("files", store.get().tree?.byId.get(store.get().folder ?? "")?.parent ?? null),
  },
  {
    id: "help",
    label: C.help.title,
    keys: [
      { key: "?", shift: true },
      { key: "/", mod: true },
    ],
    // Off until the shortcuts dialog (L4c's dialogs) exists; its run lazy-imports that module and lists `shortcuts()`.
    when: () => false,
    run() {},
  },
  {
    // A letter jumps to the next name after the focused row that starts with it; the same letter again goes on to the next.
    id: "jump",
    label: C.keys.jump,
    keys: [],
    when: (s) => orderOf(s).length > 0,
    run(char) {
      const s = store.get();
      const ids = orderOf(s);
      const names = ids.map((id) => s.tree?.byId.get(id)?.name ?? "");
      const at = focused(s);
      const hit = ids[typeahead(char ?? "", at === null ? -1 : ids.indexOf(at), names)];
      if (hit) {
        select([hit]);
        focusRow(hit);
      }
    },
  },
]);
