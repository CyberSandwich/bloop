// The preview pane: the right column beside the list, with the selection's picture, name and Information, and under it the
// card with what can be done (Open, Download, or a failed file's Retry). It shows with a selection and goes with none, with
// the phone's layout (its details are the information sheet), or when switched off (Alt+P).
/** @import {createStore} from "./files-state.js" */
/** @import {Item} from "./tree.js" */

import { F } from "../core/copy-files.js";
import { C } from "../core/copy-files-chrome.js";
import { M } from "../core/copy-files-menus.js";
import { V } from "../core/copy-files-pane.js";
import { swipe } from "../core/swipe.js";
import { byId, el } from "../core/ui.js";
import { keyLabel } from "./chords.js";
import { commandById, perform, register } from "./commands.js";
import { detail, failCard } from "./detail.js";
import { copyOf, dropDecks, shotAt, showPage } from "./media.js";
import { downloadable, viewable } from "./source.js";

/** A button of the card under the pane. @param {"primary" | "secondary"} kind @param {string} act @param {string} label @param {string} title */
const cardButton = (kind, act, label, title) =>
  el("button", { class: `btn ${kind}`, type: "button", "data-act": act, title }, [label]);

/** The card: Open where it opens something, Download, New Folder with Selection for several. None in Trash. */
function card(/** @type {import("./files-state.js").State} */ s, /** @type {Item[]} */ items) {
  const [one] = items;
  if (!one || s.view === "trash") return [];
  if (items.length === 1 && one.status === "failed") return [failCard(one)];
  const key = (/** @type {string} */ id) => keyLabel(commandById(id));
  const halves = [
    items.length > 1 && commandById("folder-with")?.when(s, undefined)
      ? cardButton("secondary", "folder-with", V.newFolderWith, M.cmd.folderWith(items.length))
      : null,
    items.length === 1 && (one.isFolder || viewable(one))
      ? cardButton("secondary", "open", F.cmd.open, C.tip(F.cmd.open, key("open")))
      : null,
    items.some(downloadable) ? cardButton("primary", "download", V.download, C.tip(V.download, key("download"))) : null,
  ].filter((b) => b !== null);
  return halves.length
    ? [el("div", { class: "fm-fix glass" }, [el("div", { class: "fm-fixb fm-halves" }, halves)])]
    : [];
}

/** @param {ReturnType<typeof createStore>} store @param {import("./commands.js").Host} host */
export function mountPane(store, host) {
  const pane = byId("pane");
  const right = /** @type {HTMLElement} */ (pane.parentElement);
  const fix = el("div", { id: "fix" });
  // The divider is drawn so the column's place is its own; dragging it to resize is the resize owner's (S5).
  const divide = el("div", {
    class: "fm-divide",
    id: "divide",
    role: "separator",
    "aria-orientation": "vertical",
    "aria-label": V.resizePane,
    hidden: "",
  });
  right.before(divide);
  right.append(fix);

  /** What the box was drawn from, so a change that is not the box's own leaves it be. */
  let shown = "";
  let slide = 0;

  /** The deck the pane pages: one selected item of several pages. */
  const pagedItem = () => {
    const s = store.get();
    const it = s.sel.size === 1 ? s.tree?.byId.get([...s.sel][0] ?? "") : undefined;
    return it && it.glyph === "deck" && it.pages > 1 && it.status === "ready" ? it : null;
  };
  const at = (/** @type {Item} */ it) => store.get().slide[it.id] ?? 0;

  function draw(force = false) {
    const s = store.get();
    const hide = !s.paneOn || s.sel.size === 0 || s.layout === "phone";
    right.hidden = divide.hidden = hide;
    if (hide) return;
    const items = [...s.sel].flatMap((id) => s.tree?.byId.get(id) ?? []);
    dropDecks("pane", s.sel);
    const [one] = items;
    const paged = items.length === 1 && one ? at(one) : 0;
    const key = JSON.stringify([
      s.view,
      items.map((i) => [i.id, i.name, i.status, i.progress, i.bytes, i.mod, i.pages, i.thumb, i.count, i.days]),
    ]);
    if (!force && key === shown && paged === slide) return;
    const box = /** @type {HTMLElement | null} */ (pane.querySelector(":scope > .fm-media"));
    if (items.length === 1 && one && key === shown && box?.querySelector(".fm-flip")) {
      slide = paged;
      return showPage(box, one, paged, false, () => draw(true));
    }
    [shown, slide] = [key, paged];
    pane.replaceChildren(...detail(s, { repaint: () => draw(true) }));
    fix.replaceChildren(...card(s, items));
  }
  store.on(["sel", "tree", "paneOn", "layout", "view", "slide"], () => draw());

  /** Steps a deck's page; the pane draws it from the store. @param {Item} it @param {number} d */
  function step(it, d) {
    const to = at(it) + d;
    if (to >= 0 && to < it.pages) store.set({ slide: { ...store.get().slide, [it.id]: to } });
  }
  const turn = swipe(pane, {
    face: () => (pagedItem() ? pane.querySelector(":scope > .fm-media > canvas:not(.ghost)") : null),
    ghost(d) {
      const it = pagedItem();
      const shot = it && shotAt("pane", it.id, at(it) + d + 1);
      return shot?.ready ? copyOf(shot.node) : null;
    },
    can(d) {
      const it = pagedItem();
      return !!it && at(it) + d >= 0 && at(it) + d < it.pages;
    },
    step(d) {
      const it = pagedItem();
      if (it) step(it, d);
    },
  });
  register([
    {
      id: "flip",
      label: V.nextSlide,
      keys: [],
      when: () => pagedItem() !== null,
      run: (arg) => turn.go(Number(arg)),
    },
  ]);
  // The arrows page a deck while the pane has the focus.
  pane.addEventListener("keydown", (e) => {
    if (!/^Arrow(Left|Right)$/.test(e.key) || !pagedItem()) return;
    e.preventDefault();
    perform("flip", e.key === "ArrowRight" ? "1" : "-1", host);
  });
  draw();
}
