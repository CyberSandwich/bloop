// Naming an item: a field over the row's name where the row is drawn on a desktop, else the dialog with the field (the
// phone, or a pin whose row this list does not show). Its stem is selected, so typing replaces it and the extension
// stays. A refused name keeps the field open, ringed, with the reason in a toast; Enter or leaving it saves, Esc keeps the
// old name. Part of the writes region: files-writes.js saves what this asks for.
/** @import {Item} from "./tree.js" */
import { choose } from "../core/choose.js";
import { C } from "../core/copy-files-chrome.js";
import { W } from "../core/copy-files-writes.js";
import { toast } from "../core/toast.js";
import { el } from "../core/ui.js";
import { store } from "./files-state.js";
import { isLink } from "./tree.js";

/** The keys list.js repaints the rows on: the field goes back into its row after each. */
const REPAINTS = /** @type {const} */ ([
  "tree",
  "loading",
  "error",
  "view",
  "folder",
  "group",
  "found",
  "sort",
  "trashSort",
  "cols",
  "open",
]);

/** The field open now: the row's id, the input, and the name's own parts it stands in for. @type {{id: string, input: HTMLInputElement, held: Node[]} | null} */
let open = null;

/** @param {string} id */
const rowOf = (id) =>
  /** @type {HTMLElement | null} */ (document.querySelector(`#list .fm-row[data-id="${CSS.escape(id)}"]`));

/** The stem selected: up to the extension's dot for a file, the whole of a folder's name. @param {HTMLInputElement} input @param {boolean} folder */
function selectStem(input, folder) {
  const dot = input.value.lastIndexOf(".");
  input.setSelectionRange(0, dot > 0 && !folder ? dot : input.value.length);
}

/** Why a name typed for `it` is refused, worded: null when it is fine. @typedef {(it: Item, typed: string) => string | null} Check */

/** Puts the field into its row (again, after a repaint made the row anew), focused where it was. */
function seat() {
  if (!open) return;
  const row = rowOf(open.id);
  const name = row?.querySelector(".fm-name");
  if (!row || !name) return close(false);
  const { input } = open;
  if (input.parentElement !== name) {
    open.held = [...name.childNodes];
    name.replaceChildren(input);
  }
  row.draggable = false;
  if (document.activeElement === input) return;
  const [from, to] = [input.selectionStart, input.selectionEnd];
  input.focus();
  input.setSelectionRange(from, to);
}

/** Closes the field, the name's parts back; `focus` hands focus to the row. @param {boolean} focus */
function close(focus) {
  if (!open) return;
  const { id, input, held } = open;
  open = null;
  const name = input.parentElement;
  if (name) name.replaceChildren(...held);
  if (focus) rowOf(id)?.focus();
}

/**
 * Asks for `it`'s new name: in its row where it is drawn and the layout has room, else in the dialog. `commit` saves a
 * name `check` passed.
 * @param {Item} it @param {Check} check @param {(name: string) => void} commit
 */
export function askName(it, check, commit) {
  close(false);
  const s = store.get();
  if (s.layout === "phone" || !rowOf(it.id)) return void askInDialog(it, check, commit);
  const input = /** @type {HTMLInputElement} */ (
    el("input", { class: "fm-rename", "aria-label": W.nameLabel, spellcheck: "false", autocomplete: "off" })
  );
  input.value = it.name;
  /** Saves what the field holds; a refusal keeps it open. */
  const save = () => {
    if (open?.input !== input) return;
    const typed = input.value.trim();
    if (!typed || typed === it.name) return close(true);
    const why = check(it, typed);
    input.classList.toggle("is-bad", why !== null);
    if (why !== null) return void toast({ title: why, body: "", error: true });
    close(true);
    commit(typed);
  };
  input.addEventListener("keydown", (e) => {
    input.classList.remove("is-bad");
    if (e.key === "Enter") save();
    else if (e.key === "Escape") close(true);
    else return;
    e.preventDefault();
  });
  // A repaint takes the row out of the page for a moment, which may blur the field; `seat` puts focus back in the same
  // pass, so a blur saves only when focus is still elsewhere once that pass is over.
  input.addEventListener("blur", () => queueMicrotask(() => document.activeElement !== input && save()));
  // A press in the field selects text; it never starts a row's drag or a band.
  input.addEventListener("pointerdown", (e) => e.stopPropagation());
  open = { id: it.id, input, held: [] };
  seat();
  selectStem(input, it.isFolder || isLink(it));
}

/** The phone's way, and a row not drawn: the dialog with the field. @param {Item} it @param {Check} check @param {(name: string) => void} commit */
async function askInDialog(it, check, commit) {
  const answer = await choose({
    title: W.rename,
    field: {
      value: it.name,
      label: W.nameLabel,
      stem: !it.isFolder && !isLink(it),
      check: (typed) => (typed === it.name ? null : check(it, typed)),
    },
    buttons: [
      { value: "cancel", label: C.act.cancel },
      { value: "save", label: W.save, primary: true },
    ],
  });
  const typed = answer.text?.trim() ?? "";
  if (answer.value === "save" && typed && typed !== it.name) commit(typed);
}

/** Keeps an open field in its row across the list's repaints. @param {ReturnType<typeof import("./files-state.js").createStore>} state */
export function mountRename(state) {
  state.on(REPAINTS, seat);
}
