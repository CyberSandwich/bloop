// Picking several rows: select mode, Select All and Deselect All, and Done (Esc). Each is a command the bars and keys read;
// a click, a tick or Shift and Cmd click is the list's own (commands.js), so first paint carries only those.
import { C } from "../core/copy-library-chrome.js";
import { pickable } from "./chosen.js";
import { register } from "./commands.js";
import { closure } from "./places.js";
import { choosing, sideFloating, store } from "./state.js";
import { orderOf } from "./tree.js";

/** @import {State} from "./state.js" */

/** The rows in front; in a chooser with all their folders hold, since a folder's tick there follows its files'. @param {State} s */
const rowsOf = (s) => {
  const { tree } = s;
  return choosing(s) && tree ? pickable(s).flatMap((id) => [...closure(tree, id)]) : orderOf(s);
};

register([
  {
    // Ticks without a modifier, for the phone (it has no hover tick, Cmd click or marquee).
    id: "select",
    label: C.act.select,
    keys: [],
    when: (s) => !s.loading && orderOf(s).length > 0,
    run: () => store.set({ selmode: true }),
  },
  {
    id: "select-all",
    label: C.act.selectAll,
    keys: [{ key: "a", mod: true }],
    when: (s) => pickable(s).some((id) => !s.sel.has(id)),
    // Ticks carried from other folders (select mode) stay.
    run() {
      const s = store.get();
      const last = orderOf(s).at(-1) ?? null;
      store.set({ sel: new Set([...s.sel, ...rowsOf(s)]), multi: true, anchor: last, focus: last });
    },
  },
  {
    id: "clear-selection",
    label: C.act.deselectAll,
    keys: [],
    when: (s) => orderOf(s).some((id) => s.sel.has(id)),
    run() {
      const s = store.get();
      const rest = [...s.sel].filter((id) => !rowsOf(s).includes(id));
      store.set({ sel: new Set(rest), multi: rest.length > 1 });
    },
  },
  {
    // Lets the selection go, and select mode with it; the floating sidebar takes the key first. A chooser's ticks stay: they
    // are what Present shows.
    id: "done",
    label: C.act.done,
    keys: [{ key: "Escape" }],
    when: (s) => (choosing(s) ? s.selmode && s.sel.size > 0 : s.sel.size > 0 || s.selmode) && !sideFloating(s),
    run: () => store.set(choosing(store.get()) ? { selmode: false } : { sel: new Set(), multi: false, selmode: false }),
  },
]);
