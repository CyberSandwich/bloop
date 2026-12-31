// The keyboard on the list: the arrows move and extend the selection, left and right open and close a folder in place,
// a typed letter jumps to the next name that starts with it, and the shortcuts list opens. Each is a command (commands.js
// reads the chords), so a key and a tap respect the same `when`.
/** @import {State} from "./state.js" */
/** @import {Command} from "./commands.js" */
import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { typeahead } from "../core/menu-keys.js";
import { chordLabel } from "./chords.js";
import { commandById, go, mayRun, perform, register } from "./commands.js";
import { rowOf } from "./drawn.js";
import { ready } from "./pending.js";
import { extendTo, select } from "./picks.js";
import { isTop } from "./places.js";
import { isMac } from "./platform.js";
import { store } from "./state.js";
import { orderOf, placeOf } from "./tree.js";

/**
 * The shortcuts list in the order it reads: groups of rows, each a name and the commands whose keys it shows (every chord
 * the first has on this platform, or the first of each when a row names two); `text` stands where there is no chord.
 * @type {{name: string, ids?: string[], text?: string}[][]}
 */
const HELP = [
  [
    { name: F.cmd.open, ids: ["open"] },
    { name: M.cmd.large, ids: ["large"] },
    { name: M.cmd.info, ids: ["info"] },
  ],
  [
    { name: F.cmd.pane, ids: ["pane"] },
    { name: F.cmd.side, ids: ["side"] },
  ],
  [
    { name: M.help.upDown, ids: ["prev", "next"] },
    { name: F.cmd.toggleOpen, ids: ["step-in", "step-out"] },
    { name: C.keys.up, ids: ["up"] },
  ],
  [
    { name: C.search, ids: ["find"] },
    { name: C.keys.jump, text: M.help.jumpKeys },
  ],
  [
    { name: C.act.selectAll, ids: ["select-all"] },
    { name: M.help.clearSelection, ids: ["done"] },
  ],
  [
    { name: M.cmd.rename, ids: ["rename"] },
    { name: C.act.newFolder, ids: ["new-folder"] },
  ],
  [
    { name: M.help.copyPaste, ids: ["copy", "paste"] },
    { name: M.cmd.undo, ids: ["undo"] },
    { name: M.cmd.redo, ids: ["redo"] },
  ],
  [
    { name: C.preselect, ids: ["preselect"] },
    { name: C.unpreselect, ids: ["unpreselect"] },
  ],
  [{ name: C.act.moveToTrash, ids: ["trash"] }],
  [{ name: M.help.thisList, ids: ["help"] }],
];

/** @param {string} id @param {boolean} mac @returns {string[]} the chords the command has on this platform */
const chordsOf = (id, mac) =>
  ((mayRun(store.get(), id) && commandById(id)?.keys) || [])
    .filter((chord) => chord.only === undefined || chord.only === (mac ? "mac" : "other"))
    .map((chord) => chordLabel(chord, mac));

/**
 * What the shortcuts dialog lists, from the commands table: a row's keys are its commands' chords on this platform, and a
 * row none of whose commands has one is left out.
 * @param {boolean} [mac]
 * @returns {(readonly [string, string])[][]} groups of [name, keys]
 */
export const shortcuts = (mac = isMac) =>
  HELP.map((group) =>
    group.flatMap(({ name, ids, text }) => {
      const all = (ids ?? []).map((id) => chordsOf(id, mac));
      const keys =
        text ?? (all.length === 1 ? (all[0] ?? []).join(" or ") : all.flatMap((c) => c.slice(0, 1)).join(" "));
      return keys.trim() === "" ? [] : [/** @type {const} */ ([name, keys])];
    }),
  ).filter((group) => group.length > 0);

/** The row the keys act on: the one with focus, else none. @param {State} s */
const focused = (s) => (s.focus !== null && orderOf(s).includes(s.focus) ? s.focus : null);

/** Gives the row keyboard focus once it is drawn. @param {string} id */
function focusRow(id) {
  store.set({ focus: id });
  store.flush();
  rowOf(id)?.focus();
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
  if (extend) extendTo(next);
  else select([next]);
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
    when: (s) => s.view === "files" && !isTop(placeOf(s)),
    run: () => go("files", store.get().tree?.byId.get(store.get().folder ?? "")?.parent ?? null),
  },
  {
    id: "help",
    label: C.help.title,
    keys: [
      { key: "?", shift: true },
      { key: "/", mod: true },
    ],
    when: () => true,
    part: "dialogs",
    run: () => void ready("dialogs", C.help.title).then((m) => m?.helpDialog()),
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
