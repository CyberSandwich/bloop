// /library's listeners: one per event type, each dispatching by its target. Rows and the page's buttons are inside
// #main; Cmd+Z, files dragged or pasted, and the page coming back are the window's or the document's.
import { byId, show } from "../core/ui.js";
import { addFiles, canAdd } from "./add.js";
import { loaded, need } from "./lazy.js";
import * as M from "./model.js";
import { go, load, openMenu, openRow, ready } from "./nav.js";
import { clickSelects, els, fileRow, folderOf, onBroadcast, state } from "./state.js";
import { clearUpNext, guard, moveBy, pendingUndo, setTick } from "./writes.js";

/** The row id and part a control belongs to. @param {EventTarget | null} target */
function partOf(target) {
  const node = /** @type {Element | null} */ (target instanceof Element ? target : null);
  const item = node?.closest("li[data-id]");
  if (!item) return null;
  const id = item.getAttribute("data-id") ?? "";
  const part = node?.closest(".lib-open")
    ? "open"
    : node?.closest(".row-more")
      ? "more"
      : node?.closest(".lib-grip")
        ? "grip"
        : "";
  return {
    id,
    part,
    item,
    up: !!item.closest("#up-list"),
    upload: item.getAttribute("data-upload"),
  };
}

/**
 * Selection, once its module has started and listens for itself; until then this file hands it a click or right click it
 * missed. Its keys act on a focused row, whose focus already asked for it.
 * @type {import("./lazy.js").Started<"select"> | null}
 */
let select = null;
const wantSelect = () => need("select").then((s) => (select = s));

/** The intent that fetches a module: pointerdown, or focus for the buttons that name one. @param {Event} e */
function intent(e) {
  const t = /** @type {Element | null} */ (e.target instanceof Element ? e.target : null);
  if (!t) return;
  const at = partOf(t);
  if (at?.part === "more") void need("menu");
  if (at?.part === "open" && e.type === "pointerdown") void need("preview").then((p) => p?.prefetch(at.id));
  if (at?.part === "grip" && e.type === "pointerdown")
    void need("reorder").then((r) => r?.grab(/** @type {PointerEvent} */ (e), at.id));
  if (t.closest("#sort")) void need("sort");
  if (t.closest("#new-folder, #filter-open, #path")) void need("folders");
  // On a desk a row is the selection's from its first press or focus (a click there picks, keys walk).
  if (t.closest("#select") || (clickSelects() && t.closest("#file-list > li[data-id], #crumbs"))) void wantSelect();
  if (t.closest("#present, #present-card")) void need("present");
  if (t.closest("#add, #add-folder, #sample")) void need("intake");
  if (t.closest("#sample")) void need("sample");
}

/** A page button's press. The button itself is passed on, not e.currentTarget: that is null once a module has loaded. @param {HTMLElement} button */
async function press(button) {
  switch (button.id) {
    case "clear":
      return void clearUpNext();
    case "add":
      if (canAdd()) els.pick.click();
      return;
    case "add-folder":
      if (canAdd()) els.pickDir.click();
      return;
    case "sample":
      if (guard()) (await ready("sample"))?.add();
      return;
    case "present":
    case "present-card": {
      const present = await need("present");
      // A failed sheet makes Present the way to /code, whose page says the same thing (design-surfaces.md "Phone").
      if (present) present.open(button);
      else location.assign("/code");
      return;
    }
    case "sort":
      return (await ready("sort"))?.open(button);
    case "trash-link":
      return (await ready("trash"))?.open();
    // Back leaves the trash, else goes up a folder; the title's path goes up and out.
    case "back":
      if (state.view === "trash") return void need("trash").then((t) => t?.close());
      return go(state.list?.path?.at(-2)?.id ?? null);
    case "path":
      return (await ready("folders"))?.pathMenu(button);
    case "new-folder":
      if (!guard()) return;
      return (await ready("folders"))?.create();
    case "filter-open":
      return (await ready("folders"))?.filter();
    case "filter-clear":
      return (await ready("folders"))?.clearFilter();
    case "select":
      return (await ready("select"))?.start();
  }
  // On a desk the way up is the crumbs.
  if (button.closest("#crumbs") && button.hasAttribute("data-drop")) go(button.getAttribute("data-drop") || null);
}

/** @param {MouseEvent} e */
async function click(e) {
  const at = partOf(e.target);
  const button = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest("button"));
  if (!at) return button && press(button);
  if (at.part === "more") await openMenu(at.id, button);
  if (at.part !== "open" || at.upload) return;
  // A desk click picks, and so does a tap once Select has been pressed: one that landed before the selection listened
  // is handed to it, else the row opens. A key's click (Enter) opens.
  if (!select && !at.up && (loaded.select || (e.detail > 0 && clickSelects()))) {
    const s = await wantSelect();
    if (s?.claim(e, at.id)) return;
  }
  await openRow(at.id, button);
}

/** @param {Event} e */
function change(e) {
  const box = /** @type {HTMLInputElement} */ (e.target);
  if (box === els.pick || box === els.pickDir) {
    void addFiles(box.files ?? []);
    box.value = "";
    return;
  }
  const at = partOf(box);
  if (box.type === "checkbox" && at) void setTick(at.id, box.checked);
}

/** A row's own keys (Space ticks, Alt+Arrow moves in Up Next), and Cmd+Z for the Undo a toast shows. @param {HTMLElement} main @param {KeyboardEvent} e */
function keydown(main, e) {
  const target = /** @type {Element} */ (e.target);
  if ((e.key === "z" || e.key === "Z") && (e.metaKey || e.ctrlKey) && !e.shiftKey) {
    if (target.closest?.("input, textarea")) return;
    const undo = pendingUndo();
    if (undo) {
      e.preventDefault();
      undo();
    }
    return;
  }
  const at = main.contains(target) ? partOf(target) : null;
  if (at?.part !== "open" || at.upload) return;
  const row = fileRow(at.id);
  if (!row) return;
  if (e.key === " ") {
    e.preventDefault();
    if (M.canTick(row)) void setTick(row.id, !row.selected);
  } else if (at.up && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    e.preventDefault();
    void moveBy(row.id, e.key === "ArrowUp" ? -1 : 1);
  }
}

/**
 * Files dropped anywhere on the page, or pasted outside a text field, join the uploads; a drop onto Up Next also ticks
 * them. Only a drag that carries files counts: a row dragged inside the page never shows the target.
 * @param {Event} event
 */
function drag(event) {
  const e = /** @type {DragEvent} */ (event);
  if (![...(e.dataTransfer?.types ?? [])].includes("Files")) return;
  e.preventDefault();
  const take = !!state.list && state.view === "files" && !els.body.classList.contains("is-deleting");
  const up = e.target instanceof Element && !!e.target.closest("#up");
  if (e.type === "dragenter") void need("intake");
  if (e.type === "drop" && take && canAdd()) {
    // The entries are read inside the event: its items are gone once it ends. A browser with no entries gives files.
    const items = [...(e.dataTransfer?.items ?? [])];
    void addFiles(
      items.flatMap((i) => i.webkitGetAsEntry?.() ?? i.getAsFile() ?? []),
      up,
    );
  }
  void import("../core/drag.js").then((m) => m.hint(e.type, take, up)).catch(() => {});
}

/** @param {ClipboardEvent} e */
function paste(e) {
  const files = e.clipboardData?.files;
  const field = /** @type {Element} */ (e.target).closest?.("input, textarea, [contenteditable]");
  if (!files?.length || state.view !== "files" || field) return;
  e.preventDefault();
  if (canAdd()) void addFiles(files);
}

export function listen() {
  const main = byId("main");
  main.addEventListener("pointerdown", intent);
  main.addEventListener("focusin", intent);
  main.addEventListener("change", change);
  main.addEventListener("click", click);
  // A right click on a row before the selection listened: its menu, once the module is here.
  main.addEventListener("contextmenu", (e) => {
    const row = e.target instanceof Element ? e.target.closest("li[data-id]:not([data-upload])") : null;
    if (select || !row || !clickSelects()) return;
    e.preventDefault();
    void wantSelect().then((s) => s?.context(e));
  });
  document.addEventListener("keydown", (e) => keydown(main, e));
  for (const type of ["dragenter", "dragover", "dragleave", "drop"]) addEventListener(type, drag);
  addEventListener("paste", paste);
  addEventListener("popstate", () => go(folderOf(), "pop"));
  addEventListener("online", () => void load(true));
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void load(true));
  addEventListener("pageshow", (e) => e.persisted && void load(true));
  onBroadcast(() => void load(true));
  // Upload Folder: a picked folder arrives flat, each file with its path; iOS Safari cannot pick one, so there is no button.
  if ("webkitdirectory" in els.pickDir) show(els.addFolder, true);
}
