// The fonts the chooser's ticked decks miss, in the Library's own words: told in a toast as a tick brings them.
/** @import {createStore} from "../library/state.js" */
import { fontsWarning } from "../core/copy-fonts.js";
import { toast } from "../core/toast.js";
import { leaves, ticksOf } from "../library/chosen.js";

/** @param {ReturnType<typeof createStore>} store */
export function mountWarnings(store) {
  let said = "";
  store.on(["tree", "sel"], (s) => {
    const [tree, sel] = [s.tree, ticksOf(s)];
    const words = fontsWarning(tree ? leaves(tree, sel).flatMap((id) => tree.byId.get(id)?.fonts ?? []) : []) ?? [];
    if (said === words.join()) return;
    said = words.join();
    const [title, body = ""] = words;
    if (title) toast({ title, body, tone: "warning" });
  });
}
