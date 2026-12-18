// Get Info. With the pane on screen it is the pane: switched on, showing the item, with the focus. Without one (the phone, or
// a pane switched off) it is a sheet holding what the pane would, and its Done.
import { M } from "../core/copy-library-menus.js";
import { V } from "../core/copy-library-pane.js";
import { openModal } from "../core/modal.js";
import { byId, el } from "../core/ui.js";
import { register } from "./commands.js";
import { detail, doneBar } from "./detail.js";
import { downloadable } from "./source.js";
import { store } from "./state.js";
import { isLink } from "./tree.js";

/**
 * The item is the selection while its sheet is open, and the list shows it; shut, the selection is what it was (on the
 * phone a selection is ticks, so a row selected only for its sheet would stay tinted). A chooser's ticks are what Approve
 * sends: its sheet shows the item and leaves them alone.
 * @param {string} id
 */
function infoSheet(id) {
  const { sel: before, chooser, tree } = store.get();
  const it = tree?.byId.get(id);
  if (!it) return;
  if (!chooser) store.set({ sel: new Set([id]) });
  const card = el("div", { class: "sheet-card glass" });
  const paint = () =>
    card.replaceChildren(...detail({ ...store.get(), sel: new Set([id]) }, { sheet: true, repaint: paint }));
  paint();
  // The item's act closes the sheet too: its click runs the command on this item first. A chooser's has none, as its
  // large view has none: what is done with the item is its page's.
  const [verb, label] = isLink(it) ? ["open", M.cmd.openLink] : ["download", V.download];
  const act =
    !chooser && (isLink(it) ? it.url : downloadable(it))
      ? [
          el("button", { class: "btn secondary", type: "button", "data-close": "", "data-act": verb, "data-arg": id }, [
            label,
          ]),
        ]
      : [];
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

register([
  {
    id: "info",
    label: M.cmd.info,
    keys: [
      { key: "i", mod: true, only: "mac" },
      { key: "Enter", alt: true, only: "other" },
    ],
    when: (s, arg) => arg !== undefined || s.focus !== null || s.sel.size > 0,
    run(arg) {
      const s = store.get();
      const id = arg ?? s.focus ?? [...s.sel][0];
      if (!id) return;
      if (s.layout === "phone") return infoSheet(id);
      store.set({ paneOn: true, sel: new Set([id]), anchor: id, focus: id });
      store.flush();
      byId("pane").focus();
    },
  },
]);
