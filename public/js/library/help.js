// The keyboard shortcuts: one list of the keys, in groups, in a dialog that closes on Done or Escape.
import { C } from "../core/copy-files-chrome.js";
import { openModal } from "../core/modal.js";
import { el } from "../core/ui.js";
import { isMac } from "./chords.js";

export function helpDialog() {
  const groups = C.help.rows(isMac, isMac ? "⌘" : "Ctrl+");
  const rows = groups.flatMap((rows, i) => [
    ...(i ? [el("hr", { role: "separator" })] : []),
    el(
      "dl",
      {},
      rows.map(([name, keys]) =>
        el("div", {}, [el("dt", {}, [name ?? ""]), el("dd", {}, [el("kbd", {}, [keys ?? ""])])]),
      ),
    ),
  ]);
  openModal(
    el("dialog", { class: "fm-dialog glass is-keys", "aria-label": C.help.title }, [
      el("div", { class: "fm-keys" }, rows),
      el("form", { method: "dialog", class: "fm-btns" }, [
        el("button", { class: "framed fm-ink", value: "ok", autofocus: "" }, [C.help.done]),
      ]),
    ]),
  );
}
