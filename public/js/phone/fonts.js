// The chooser's line on the fonts its ticked decks miss, in the dock over Approve: read as the person decides, and the
// list under their finger does not move. The dock's height, and so the list's room, follows it (phone.js).
/** @import {createStore} from "../library/state.js" */
import { fontsLine } from "../core/copy-fonts.js";
import { byId, el, setText } from "../core/ui.js";
import { leaves } from "../library/tree.js";

/** @param {ReturnType<typeof createStore>} store */
export function mountFonts(store) {
  const line = el("p", { class: "fm-fonts glass small", role: "status" });
  byId("dock").prepend(line);
  store.on(["tree", "sel"], ({ tree, sel }) =>
    setText(line, fontsLine(tree ? leaves(tree, sel).flatMap((id) => tree.byId.get(id)?.fonts ?? []) : [])),
  );
}
