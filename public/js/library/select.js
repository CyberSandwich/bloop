// Selection and its keys (design-surfaces.md "Library"), loaded on intent (library/events.js). On a desk, as in Finder and Explorer: a click selects,
// Cmd/Ctrl toggles, Shift takes a range, a double click or Enter opens, Delete trashes, F2 renames, a right click is the
// row's menu, and the selection drags onto a folder or a crumb to move. On a phone a selection is a mode, as in iOS
// Files: a long press or Select starts it, circles stand in for the Up Next ticks, and a tap selects instead of opening.
// The Up Next tick is its own control and is never the selection. A bar at the foot holds Move and Trash for what is selected.
import { openMenu as showMenu } from "../core/menu.js";
import { tickBox } from "../core/rows.js";
import { byId, el } from "../core/ui.js";
import { need } from "./lazy.js";
import { openMenu, openRow } from "./nav.js";
import { range } from "./range.js";
import { paintHooks, partsOf } from "./row-view.js";
import { clickSelects, els, state } from "./state.js";
import { trashFile } from "./writes.js";

const MOVE = "application/x-bloop-move";
const HOLD_MS = 450;
const ROW = "#file-list > li[data-id]:not([data-upload])";
/** A field takes its own keys: the list's never fire in one. */
const FIELD = "input, textarea, select, [contenteditable]";

export function start() {
  const main = /** @type {HTMLElement} */ (document.getElementById("main"));
  /** @type {Set<string>} ids of files and folders both: they never collide */
  const picked = new Set();
  /** The row a Shift range starts from. @type {string | null} */
  let anchor = null;
  /** The phone's mode: circles and a bar until Done. */
  let mode = false;
  /** What a drag in flight carries. @type {{files: string[], folders: string[]} | null} */
  let dragging = null;
  /** @type {HTMLElement | null} */
  let over = null;
  /** A long press just started the mode: the click that ends it is not a tap. */
  let held = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** The last pointer's kind: a touch screen's long press also fires contextmenu, which is the mode's, not the menu's. */
  let lastType = "mouse";

  /** @param {string} label @param {string} feature */
  const barButton = (label, feature) =>
    /** @type {HTMLButtonElement} */ (
      el("button", { class: "btn text", type: "button", "data-feature": feature }, [label])
    );
  const count = el("h2", { class: "lib-selcount", "aria-live": "polite" });
  const all = barButton("Select All", "select-all");
  const move = barButton("Move", "select-move");
  const trash = barButton("Move to Trash", "select-trash");
  trash.classList.add("lib-danger");
  const done = barButton("Done", "select-done");
  const bar = el("div", { class: "lib-selbar glass", role: "toolbar", "aria-label": "Selection", hidden: "" }, [
    count,
    all,
    move,
    trash,
    done,
  ]);
  // The list's own: on a desk it sticks to the foot of the files column (library.css), never over the Up Next card.
  byId("files").append(bar);

  const rows = () => [...main.querySelectorAll(ROW)];
  const idOf = (/** @type {Element} */ row) => row.getAttribute("data-id") ?? "";
  const ids = () => rows().map(idOf);

  /**
   * Draws the selection on the rows as they stand: idempotent, so a repaint (paintHooks.after) and a click both call it.
   * What is no longer listed leaves the selection.
   */
  function decorate() {
    const desk = clickSelects();
    const present = new Set(ids());
    for (const id of [...picked]) if (!present.has(id)) picked.delete(id);
    for (const row of rows()) {
      const id = idOf(row);
      const on = picked.has(id);
      row.classList.toggle("is-picked", on);
      // A row holds three controls, so the list is a plain list, never a listbox: the selection is a description on the
      // row's own button (not aria-pressed, whose Space would promise a toggle; Space ticks Up Next).
      const open = row.querySelector(".lib-open");
      if (on) open?.setAttribute("aria-description", "Selected");
      else open?.removeAttribute("aria-description");
      if (desk) /** @type {HTMLElement} */ (row).draggable = true;
      let box = /** @type {HTMLInputElement | null} */ (row.querySelector(".lib-pick input"));
      if (mode && !box) {
        const name = row.querySelector(".row-name")?.textContent ?? "";
        const circle = tickBox(`Select ${name}`, false, { "data-key": `pick:${id}` });
        circle.classList.add("lib-pick");
        box = /** @type {HTMLInputElement} */ (circle.querySelector("input"));
        row.prepend(circle);
      }
      if (!mode) row.querySelector(".lib-pick")?.remove();
      if (box) box.checked = on;
    }
    const shown = mode || picked.size > 0;
    bar.hidden = !shown;
    els.body.classList.toggle("is-selecting", shown);
    els.body.classList.toggle("is-selmode", mode);
    const select = document.getElementById("select");
    if (select) select.textContent = mode ? "Cancel" : "Select";
    count.textContent = picked.size ? `${picked.size} Selected` : "Select Items";
    move.disabled = trash.disabled = picked.size === 0;
    all.textContent = picked.size === present.size && present.size > 0 ? "Select None" : "Select All";
  }

  /** @param {Iterable<string>} next @param {string | null} [from] */
  function pick(next, from = anchor) {
    picked.clear();
    for (const id of next) picked.add(id);
    anchor = from;
    decorate();
  }

  /** The selection as the two lists the server takes. @param {string[]} [chosen] */
  const split = (chosen = [...picked]) => {
    const folders = new Set(state.list?.folders?.map((/** @type {{id: string}} */ f) => f.id));
    return { files: chosen.filter((id) => !folders.has(id)), folders: chosen.filter((id) => folders.has(id)) };
  };

  /** The rows a key acts on: the selection, else the row holding focus (an Up Next row too). */
  const targets = () => {
    if (picked.size) return [...picked];
    const row = document.activeElement?.closest("li[data-id]:not([data-upload])");
    return row ? [idOf(row)] : [];
  };

  function end() {
    mode = false;
    picked.clear();
    anchor = null;
    decorate();
  }

  /** @param {HTMLElement | null} opener */
  async function moveSelected(opener) {
    const { files, folders } = split();
    (await need("folders"))?.moveSheet(files, folders, opener);
  }

  /** One file keeps trashFile's Undo, which puts it back in its Up Next place; anything else goes as a group. @param {string[]} [chosen] */
  async function trashSelected(chosen = targets()) {
    const { files, folders } = split(chosen);
    const [only] = files;
    if (only && files.length + folders.length === 1) await trashFile(only);
    else await (await need("folders"))?.trashMany(files, folders);
    if (mode) end();
  }

  /** The selection's own menu, when a right click lands on a row of several. @param {HTMLElement} opener */
  function manyMenu(opener) {
    showMenu({
      opener,
      label: `${picked.size} Selected`,
      items: [
        { label: "Move to Folder", icon: partsOf("folder-input"), run: () => void moveSelected(opener) },
        { label: "Move to Trash", icon: partsOf("trash-2"), danger: true, run: () => void trashSelected() },
      ],
    });
  }

  // ---- Pointer ------------------------------------------------------------------------------------------------------
  /** A click on a row's own button, by the model in force: a desk click picks, a phone tap in the mode toggles. @param {MouseEvent} e @param {string} id */
  function choose(e, id) {
    const toggled = () => (picked.has(id) ? [...picked].filter((x) => x !== id) : [...picked, id]);
    if (mode || e.metaKey || e.ctrlKey) return pick(toggled(), id);
    if (e.shiftKey) return pick(range(ids(), anchor, id), anchor ?? id);
    pick([id], id);
  }

  /** @param {Event} e */
  const intercept = (e) => {
    const target = /** @type {Element} */ (e.target);
    const row = target.closest(ROW);
    if (held && e.type === "click") {
      held = false;
      e.stopPropagation();
      return e.preventDefault();
    }
    if (!row) return;
    const open = target.closest(".lib-open");
    const circle = target.closest(".lib-pick");
    if (e.type === "change" ? !circle : !open || !(clickSelects() || mode)) return;
    e.stopPropagation();
    e.preventDefault?.();
    choose(/** @type {MouseEvent} */ (e), idOf(row));
  };
  for (const type of ["click", "change"]) main.addEventListener(type, intercept, true);

  main.addEventListener("dblclick", (e) => {
    const target = /** @type {Element} */ (e.target);
    const row = target.closest(ROW);
    if (clickSelects() && !mode && row && target.closest(".lib-open"))
      void openRow(idOf(row), /** @type {HTMLElement} */ (target.closest(".lib-open")));
  });

  // Empty space clears the selection, as in Finder.
  document.addEventListener("click", (e) => {
    const target = /** @type {Element} */ (e.target);
    if (
      clickSelects() &&
      !mode &&
      picked.size &&
      !target.closest("button, a, input, label, li, dialog, .lib-selbar, [popover]")
    )
      pick([], null);
  });

  // A long press starts the phone's mode with that row picked; the click that ends the press is swallowed.
  const cancelHold = () => clearTimeout(timer);
  main.addEventListener("pointerdown", (e) => {
    lastType = e.pointerType;
    held = false;
    const row = /** @type {Element} */ (e.target).closest(ROW);
    if (e.pointerType === "mouse" || mode || !row || !(/** @type {Element} */ (e.target).closest(".lib-open"))) return;
    timer = setTimeout(() => {
      held = true;
      mode = true;
      pick([idOf(row)], idOf(row));
      navigator.vibrate?.(10);
    }, HOLD_MS);
  });
  for (const type of ["pointerup", "pointercancel", "pointermove", "scroll"])
    main.addEventListener(type, cancelHold, true);

  /** A right click on a row: its menu, or the selection's. @param {MouseEvent} e */
  function context(e) {
    const row = /** @type {Element} */ (e.target).closest("li[data-id]:not([data-upload])");
    if (!row) return;
    e.preventDefault();
    // A long press on a touch screen is the mode's, above; only a mouse's right click is the menu.
    if (lastType !== "mouse") return;
    const id = idOf(row);
    if (row.closest("#file-list") && !picked.has(id)) pick([id], id);
    const opener = /** @type {HTMLElement | null} */ (row.querySelector(".row-more") ?? row.querySelector(".lib-open"));
    if (!opener) return;
    if (picked.size > 1 && picked.has(id)) manyMenu(opener);
    else void openMenu(id, opener);
  }
  main.addEventListener("contextmenu", context);

  // ---- Keys ---------------------------------------------------------------------------------------------------------
  /** @param {string} id */
  const focusRow = (id) =>
    /** @type {HTMLElement | null} */ (
      document.querySelector(`#file-list > li[data-id="${CSS.escape(id)}"] .lib-open`)
    )?.focus();

  /** Arrow keys walk the rows: one selects it, with Shift the range from the anchor grows. @param {KeyboardEvent} e */
  function walk(e) {
    const list = ids();
    const inList = !!document.activeElement?.closest("#file-list");
    if (!list.length || !(inList || picked.size)) return false;
    const at = document.activeElement?.closest(ROW);
    const from = at ? idOf(at) : (anchor ?? list[0] ?? "");
    const to =
      list[Math.max(0, Math.min(list.length - 1, list.indexOf(from) + (e.key === "ArrowDown" ? 1 : -1)))] ?? from;
    if (e.shiftKey) pick(range(list, anchor ?? from, to), anchor ?? from);
    else pick([to], to);
    focusRow(to);
    return true;
  }

  /** @param {string} id */
  const openerOf = (id) =>
    /** @type {HTMLElement | null} */ (document.querySelector(`li[data-id="${CSS.escape(id)}"] .lib-open`));

  /** The list's keys. @param {KeyboardEvent} e */
  function onKey(e) {
    const target = /** @type {Element} */ (e.target);
    if (target.closest?.(FIELD) || document.querySelector("dialog[open]")) return;
    const meta = e.metaKey || e.ctrlKey;
    const key = e.key;
    const one = targets().length === 1 ? targets()[0] : undefined;
    const row = target.closest?.(ROW);
    // The list's keys act when focus is on the page itself, a row, the bar or a crumb: not on the Sort button, say.
    const scoped = target === document.body || !!target.closest?.("li[data-id], .lib-selbar, .lib-crumbs");
    if (meta && e.shiftKey && key.toLowerCase() === "n") {
      // Best effort: a browser may keep this shortcut for itself.
      e.preventDefault();
      void need("folders").then((/** @type {any} */ f) => f?.create());
    } else if (!(clickSelects() || mode) || !scoped) {
      return;
    } else if (meta && key.toLowerCase() === "a") {
      e.preventDefault();
      pick(ids(), anchor);
    } else if (key === "Escape" && (picked.size || mode)) {
      end();
    } else if ((key === "ArrowDown" || key === "ArrowUp") && !e.altKey) {
      if (walk(e)) e.preventDefault();
    } else if (key === "Delete" || key === "Backspace") {
      if (!targets().length) return;
      e.preventDefault();
      void trashSelected();
    } else if (one && key === "F2") {
      e.preventDefault();
      void openMenu(one, openerOf(one), "rename");
    } else if (row && key === "Enter" && clickSelects() && !mode) {
      // Enter opens the focused row on every platform; the button's own click would only select it.
      e.preventDefault();
      void openRow(idOf(row), openerOf(idOf(row)));
    }
  }
  document.addEventListener("keydown", (e) => {
    if (!e.defaultPrevented) onKey(e);
  });

  // ---- Drag to move -------------------------------------------------------------------------------------------------
  /** Where a drag would land: a folder row not being dragged, or a crumb other than the open folder's. @param {DragEvent} e @returns {{node: HTMLElement, to: string | null} | null} */
  function dropAt(e) {
    const node = /** @type {HTMLElement | null} */ (
      /** @type {Element} */ (e.target).closest?.("li[data-folder], [data-drop]")
    );
    if (!dragging || !node || node.hasAttribute("aria-current")) return null;
    const to = node.hasAttribute("data-drop") ? node.getAttribute("data-drop") || null : idOf(node);
    return to !== null && picked.has(to) ? null : { node, to };
  }
  const mark = (/** @type {HTMLElement | null} */ node) => {
    if (over === node) return;
    over?.classList.remove("is-drop");
    over = node;
    over?.classList.add("is-drop");
  };

  document.addEventListener("dragstart", (e) => {
    const row = /** @type {Element} */ (e.target).closest?.(ROW);
    if (!clickSelects() || !row || !e.dataTransfer) return;
    if (!picked.has(idOf(row))) pick([idOf(row)], idOf(row));
    dragging = split();
    e.dataTransfer.setData(MOVE, [...picked].join(","));
    e.dataTransfer.effectAllowed = "move";
  });
  document.addEventListener("dragover", (e) => {
    const hit = dropAt(e);
    mark(hit?.node ?? null);
    if (!hit || !e.dataTransfer) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  });
  document.addEventListener("drop", (e) => {
    const hit = dropAt(e);
    mark(null);
    if (!hit || !dragging) return;
    e.preventDefault();
    const { files, folders } = dragging;
    dragging = null;
    void need("folders").then((/** @type {any} */ f) => f?.moveTo(files, folders, hit.to));
  });
  document.addEventListener("dragend", () => {
    mark(null);
    dragging = null;
  });

  // ---- The bar ------------------------------------------------------------------------------------------------------
  all.addEventListener("click", () => pick(picked.size === ids().length ? [] : ids(), anchor));
  done.addEventListener("click", end);
  move.addEventListener("click", () => void moveSelected(move));
  trash.addEventListener("click", () => void trashSelected());

  paintHooks.after = decorate;
  decorate();

  /** `start`: the Select button toggles the phone's mode. */
  return {
    start: () => {
      if (mode) return end();
      mode = true;
      decorate();
    },
    reset: end,
    // What happened before this module listened: library/events.js hands it over once it has loaded.
    /** A row's click, taken when the model in force picks (a desk, or the mode). */
    claim(/** @type {MouseEvent} */ e, /** @type {string} */ id) {
      if (!clickSelects() && !mode) return false;
      choose(e, id);
      return true;
    },
    context,
  };
}
