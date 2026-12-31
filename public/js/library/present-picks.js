// How rows are picked where files are chosen to be presented (phone/choose.js): the ticks are what Present shows, so a click
// that does not tick only looks, no key or view takes a tick away, and a folder's tick means all in it. In Trash they rest.
/** @import {State} from "./state.js" */
import { ticked, ticksOf, withTicks } from "./chosen.js";
import { register } from "./commands.js";
import { flip, presentBy } from "./picks.js";
import { closure } from "./places.js";
import { range } from "./range.js";
import { choosing, store } from "./state.js";
import { orderOf } from "./tree.js";

/** The keys that act on one row mean the one in focus, never what is ticked. */
const ONE_ROW = new Set(["open", "rename"]);
/** The row in focus, while it is on the list. @param {State} s */
const focused = (s) => (s.focus !== null && orderOf(s).includes(s.focus) ? s.focus : undefined);

/** One row's tick, by the folder rule (chosen.js `ticked`): the other ticks stay. @param {string} id */
function tick(id) {
  const { tree, sel } = store.get();
  if (tree) store.set({ sel: ticked(tree, sel, id), multi: true, anchor: id, focus: id, peek: id });
}

presentBy({
  select: (ids, anchor) => store.set({ peek: ids.at(-1) ?? null, anchor, focus: ids.at(-1) ?? store.get().focus }),
  flip: tick,
  // Every row from the anchor to `id` ticked, a folder with all inside it.
  extend(id) {
    const { tree, anchor, sel } = store.get();
    if (!tree || anchor === null) return tick(id);
    const reach = range(orderOf(store.get()), anchor, id).flatMap((r) => [...closure(tree, r)]);
    store.set({ sel: new Set([...sel, ...reach]), multi: true, focus: id, peek: id });
  },
  band(base, ids) {
    const { tree } = store.get();
    const all = tree ? ids.flatMap((id) => [...closure(tree, id)]) : ids;
    store.set({ sel: new Set([...base, ...all]), multi: true });
  },
  // What is added there is meant to be shown, so it is ticked too, also while Trash is in view; a new folder is only looked at.
  land(s, ids, presents) {
    const last = ids.at(-1) ?? null;
    return {
      ...(presents ? withTicks(s, new Set([...ticksOf(s), ...ids])) : {}),
      ...(s.kept ? {} : { peek: last, anchor: last, focus: last }),
    };
  },
  // Always kept, apart while Trash is in view, which starts with none of its own.
  move(s, to) {
    const [was, is] = [s.view === "trash", to.view === "trash"];
    if (was === is) return {};
    const none = { sel: new Set(), anchor: null, multi: false };
    if (is) return { ...none, selmode: false, kept: { sel: s.sel, selmode: s.selmode } };
    return { ...none, ...s.kept, kept: null };
  },
  keyed: (s, command) => (ONE_ROW.has(command) ? focused(s) : undefined),
});

register([
  {
    // As a grid's row is picked from the keys; Space alone is the Library's large view here too.
    id: "tick",
    label: "",
    keys: [{ key: " ", shift: true }],
    when: (s) => choosing(s) && s.selmode && focused(s) !== undefined,
    run() {
      const id = focused(store.get());
      if (id) flip(id);
    },
  },
]);
