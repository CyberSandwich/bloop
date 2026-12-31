// A text to copy by hand, on the phone, where the browser refused the clipboard: a sheet with the text selected. Its look
// is sheet.css's and module-box.css's `.sheet-text`.
import { openModal } from "./modal.js";
import { el } from "./ui.js";

/** @param {string} label @param {string} text @returns {{close: () => void}} */
export function openTextSheet(label, text) {
  const paper = el("textarea", { class: "sheet-text", readonly: "", rows: "5", "aria-label": label });
  paper.value = text;
  const dialog = el("dialog", { class: "sheet", "aria-label": label }, [
    el("div", { class: "sheet-card glass" }, [el("div", { class: "sheet-head" }, [el("h2", {}, [label])]), paper]),
    el("div", { class: "sheet-foot glass" }, [
      el("button", { class: "btn primary", type: "button", "data-close": "" }, ["Done"]),
    ]),
  ]);
  openModal(dialog);
  paper.focus();
  paper.select();
  return { close: () => dialog.close() };
}
