// Get Info. With the pane on screen it is the pane: switched on, showing the item, with the focus. Without one (the phone, or
// a pane switched off) it is a sheet holding what the pane would, and its Done.
import { V } from "../core/copy-library-pane.js";
import { openModal } from "../core/modal.js";
import { byId, el } from "../core/ui.js";
import { chosen } from "./chosen.js";
import { takes } from "./commands.js";
import { detail, doneBar } from "./detail.js";
import { actsOf } from "./item-acts.js";
import { choosing, store } from "./state.js";
import { isLink } from "./tree.js";

/**
 * The item is the selection while its sheet is open, and the list shows it; shut, the selection is what it was (on the
 * phone a selection is ticks, so a row selected only for its sheet would stay tinted). A chooser's ticks are what Approve
 * sends: its sheet shows the item and leaves them alone.
 * @param {string} id
 */
function infoSheet(id) {
  const s = store.get();
  const { sel: before, tree } = s;
  const chooser = choosing(s);
  const it = tree?.byId.get(id);
  if (!it) return;
  if (!chooser) store.set({ sel: new Set([id]) });
  const card = el("div", { class: "sheet-card glass" });
  const paint = () =>
    card.replaceChildren(...detail({ ...store.get(), sel: new Set([id]) }, { sheet: true, repaint: paint }));
  paint();
  // The item's act closes the sheet too: its click runs the command on this item first. A file is opened by its picture,
  // so the bar holds what else there is to do.
  const act = actsOf(it, { trash: s.view === "trash", bare: s.bare })
    .filter((a) => a.id === "download" || a.id === "resume" || (a.id === "open" && isLink(it)))
    .map((a) =>
      el("button", { class: "btn secondary", type: "button", "data-close": "", "data-act": a.id, "data-arg": id }, [
        a.label,
      ]),
    );
  const dialog = el("dialog", { class: "sheet", "aria-label": V.information }, [card, doneBar(...act)]);
  if (!chooser)
    dialog.addEventListener(
      "close",
      () => {
        const { tree: now } = store.get();
        store.set({ sel: new Set([...before].filter((kept) => now?.byId.has(kept))) });
      },
      { once: true },
    );
  openModal(dialog);
}

takes("info", (arg) => {
  const s = store.get();
  const id = arg ?? s.focus ?? chosen(s)[0];
  if (!id) return;
  if (s.layout === "phone" || s.show) return infoSheet(id);
  store.set({ paneOn: true, anchor: id, focus: id, ...(choosing(s) ? { peek: id } : { sel: new Set([id]) }) });
  store.flush();
  byId("pane").focus();
});
