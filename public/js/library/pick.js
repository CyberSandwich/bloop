// Picking several rows: select mode, Select All and Deselect All, and Done (Esc). Each is a command the bars and keys read;
// a click, a tick or Shift and Cmd click is the list's own (commands.js), so first paint carries only those.
import { C } from "../core/copy-files-chrome.js";
import { register, select } from "./commands.js";
import { sideFloating, store } from "./files-state.js";
import { orderOf } from "./tree.js";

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
    when: (s) => orderOf(s).some((id) => !s.sel.has(id)),
    // Ticks carried from other folders (select mode) stay.
    run: () => select([...new Set([...store.get().sel, ...orderOf(store.get())])], undefined, true),
  },
  {
    id: "clear-selection",
    label: C.act.deselectAll,
    keys: [],
    when: (s) => orderOf(s).some((id) => s.sel.has(id)),
    run() {
      const s = store.get();
      const rest = [...s.sel].filter((id) => !orderOf(s).includes(id));
      store.set({ sel: new Set(rest), multi: rest.length > 1 });
    },
  },
  {
    // Lets the selection go, and select mode with it; the floating sidebar takes the key first.
    id: "done",
    label: C.act.done,
    keys: [{ key: "Escape" }],
    when: (s) => (s.sel.size > 0 || s.selmode) && !sideFloating(s),
    run: () => store.set({ sel: new Set(), multi: false, selmode: false }),
  },
]);
