// Preselect for Approval: the files and links a member marks come ticked in the list they approve from (/a, on any device),
// so Approve is the one tap left (phone/choose.js reads them; the account keeps them, prefs.js). The list draws the mark (list.js);
// here are the two commands, for one row or a selection, and the words that float by a mark under the pointer.
/** @import {State} from "./state.js" */
import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { el } from "../core/ui.js";
import { chosen } from "./chosen.js";
import { register } from "./commands.js";
import { covered, offered, withMarks, withoutMarks } from "./marks.js";
import { closure } from "./places.js";
import { savePrefs } from "./prefs.js";
import { behind, store } from "./state.js";
import { onPage } from "./tree.js";

/** The library's own tree, where a folder's mark covers what it holds, also from a session's list. */
const treeNow = () => behind.get().tree;

/** The items asked about, the row pointed at or else the selection, that the list can offer: private ones, out of Trash. @param {State} s @param {string | undefined} arg */
const targets = (s, arg) =>
  s.view === "trash" || s.moving
    ? []
    : (arg ? [arg] : chosen(s)).filter((id) => offered(treeNow()?.byId.get(id)) && !onPage(treeNow(), id));

/**
 * Of those, the ones not marked yet, and the ones that are or hold something marked: a mixed selection, or a folder marked
 * in part, is offered both commands.
 * @param {State} s @param {string | undefined} arg
 */
function split(s, arg) {
  const tree = treeNow();
  const [ids, on] = [targets(s, arg), covered(tree, s.preselected)];
  return {
    unmarked: ids.filter((id) => !on.has(id)),
    marked: ids.filter((id) => tree && closure(tree, id).some((at) => on.has(at))),
  };
}

/** Keeps the marks, as many as there are. @param {ReadonlySet<string>} next */
const keep = (next) => void savePrefs({ preselected: [...next] });

register([
  {
    id: "preselect",
    label: C.preselect,
    keys: [{ key: "a", alt: true }],
    when: (s, arg) => split(s, arg).unmarked.length > 0,
    run(arg) {
      const [s, tree] = [store.get(), treeNow()];
      if (tree) keep(withMarks(tree, s.preselected, split(s, arg).unmarked));
    },
  },
  {
    id: "unpreselect",
    label: C.unpreselect,
    keys: [{ key: "a", alt: true, shift: true }],
    when: (s, arg) => split(s, arg).marked.length > 0,
    run(arg) {
      const [s, tree] = [store.get(), treeNow()];
      if (tree) keep(withoutMarks(tree, s.preselected, split(s, arg).marked));
    },
  },
]);

/** The gap between a mark's row and its words. */
const GAP = 4;

/** The words over a mark while a mouse is on it. */
export function mountPreselect() {
  const tip = el("div", { class: "fm-tip glass glass-pane", popover: "manual", "aria-hidden": "true" }, [
    F.preselected,
  ]);
  document.body.append(tip);
  const hide = () => tip.matches(":popover-open") && tip.hidePopover();
  document.addEventListener("pointerover", (e) => {
    const mark = e.pointerType === "mouse" && e.target instanceof Element ? e.target.closest(".fm-pre") : null;
    if (!mark) return hide();
    const [at, row] = [mark.getBoundingClientRect(), mark.closest(".fm-row")?.getBoundingClientRect()];
    tip.showPopover();
    tip.style.setProperty("left", `${at.left}px`);
    tip.style.setProperty("top", `${Math.max(GAP, (row ?? at).top - tip.offsetHeight - GAP)}px`);
  });
  for (const gone of ["pointerdown", "scroll"]) document.addEventListener(gone, hide, { capture: true, passive: true });
}
