// ask.js's wider form, for a page that needs more than one question with Cancel and an action: a message tinted by its tone
// (a warning, a danger) over its icon, any number of buttons, an "Apply to All" box, or a list of keyed rows in place of
// the message. Kept apart so the pages that only ask pay for none of it.
import { ICONS } from "./icons.js";
import { openModal } from "./modal.js";
import { el, icon } from "./ui.js";

/**
 * Resolves with the button pressed (its value; "cancel" for Escape and a tap outside) and whether the box was ticked.
 * @param {object} o
 * @param {string} o.title
 * @param {string} [o.line]
 * @param {"warn" | "danger"} [o.tone] tints the message and gives it `mark`
 * @param {import("../types.js").IconPart[]} [o.mark] the tone's icon
 * @param {readonly {value: string, label: string, rose?: boolean, primary?: boolean}[]} o.buttons in the order shown; the primary takes focus
 * @param {string} [o.all] the box that applies the answer to what is left, by its label
 * @param {readonly (readonly (readonly [string, string])[])[]} [o.list] groups of [name, keys] rows, with no message
 * @returns {Promise<{value: string, all: boolean}>}
 */
export function choose({ title, line, tone, mark, buttons, all, list }) {
  return new Promise((resolve) => {
    // A list has no message of its own: its title names the dialog.
    const bare = list !== undefined && !tone && !line;
    const message = el("div", { class: `fm-msg${tone ? ` is-${tone}` : ""}` }, [
      ...(tone && mark ? [icon(mark)] : []),
      el("h2", { id: "ask-title" }, [title]),
      ...(line ? [el("p", {}, [line])] : []),
    ]);
    const rows = el(
      "div",
      { class: "fm-rows" },
      (list ?? []).flatMap((group, i) => [
        ...(i ? [el("hr", { role: "separator" })] : []),
        el(
          "dl",
          {},
          group.map(([name, keys]) => el("div", {}, [el("dt", {}, [name]), el("dd", {}, [el("kbd", {}, [keys])])])),
        ),
      ]),
    );
    const box = el("input", { type: "checkbox" });
    // Two buttons with no primary: Cancel is the one Enter takes.
    const lone = buttons.length === 2 && !buttons.some((b) => b.primary);
    const dialog = el(
      "dialog",
      {
        class: `fm-dialog glass${list ? " is-list" : ""}`,
        ...(tone ? { role: "alertdialog" } : {}),
        ...(bare ? { "aria-label": title } : { "aria-labelledby": "ask-title" }),
      },
      [
        ...(bare ? [] : [message]),
        ...(list ? [rows] : []),
        ...(all
          ? [el("label", { class: "fm-all" }, [box, el("span", { class: "fm-tickbox" }, [icon(ICONS.check)]), all])]
          : []),
        el(
          "form",
          { class: "fm-btns", method: "dialog" },
          buttons.map((b) =>
            el(
              "button",
              {
                class: `framed${b.rose ? " rose" : ""}${b.primary ? " fm-ink" : ""}`,
                value: b.value,
                ...(b.primary || (lone && b.value === "cancel") ? { autofocus: "" } : {}),
              },
              [b.label],
            ),
          ),
        ),
      ],
    );
    dialog.addEventListener("close", () => resolve({ value: dialog.returnValue || "cancel", all: box.checked }));
    openModal(dialog);
  });
}
