// ask.js's wider form, for a page that needs more than one question with Cancel and an action: a message tinted by its tone
// (a warning, a danger) over its icon, any number of buttons, an "Apply to All" box, or a list of keyed rows in place of
// the message, or a text field. Kept apart so the pages that only ask pay for none of it.
import { ICONS } from "./icons.js";
import { openModal } from "./modal.js";
import { toast } from "./toast.js";
import { el, icon } from "./ui.js";

/**
 * Resolves with the button pressed (its value; "cancel" for Escape and a tap outside), whether the box was ticked, and
 * what the field holds.
 * @param {object} o
 * @param {string} o.title
 * @param {string} [o.line]
 * @param {"warn" | "danger"} [o.tone] tints the message and gives it `mark`
 * @param {import("../types.js").IconPart[]} [o.mark] the tone's icon
 * @param {readonly {value: string, label: string, rose?: boolean, primary?: boolean}[]} o.buttons in the order shown; the primary takes focus
 * @param {string} [o.all] the box that applies the answer to what is left, by its label
 * @param {readonly (readonly (readonly [string, string])[])[]} [o.list] groups of [name, keys] rows, with no message
 * @param {{value: string, label: string, stem?: boolean, check?: (text: string) => string | null}} [o.field] a text
 *   field in place of the message, focused with its text selected (`stem`: up to the extension's dot); `check` says why
 *   the primary cannot take the text, which keeps the dialog open, rings the field and says why in a toast
 * @returns {Promise<{value: string, all: boolean, text: string}>}
 */
export function choose({ title, line, tone, mark, buttons, all, list, field }) {
  return new Promise((resolve) => {
    // A list or a field has no message of its own: its title names the dialog.
    const bare = (list !== undefined || field !== undefined) && !tone && !line;
    const input = field
      ? /** @type {HTMLInputElement} */ (
          el("input", {
            class: "fm-field",
            "aria-label": field.label,
            placeholder: title,
            autocomplete: "off",
            spellcheck: "false",
          })
        )
      : null;
    if (input) input.value = field?.value ?? "";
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
        ...(input ? [input] : []),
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
                ...((b.primary && !input) || (lone && b.value === "cancel") ? { autofocus: "" } : {}),
              },
              [b.label],
            ),
          ),
        ),
      ],
    );
    dialog.addEventListener("close", () =>
      resolve({ value: dialog.returnValue || "cancel", all: box.checked, text: input?.value ?? "" }),
    );
    openModal(dialog);
    if (!input) return;
    const primary = buttons.find((b) => b.primary)?.value ?? "";
    /** Whether the primary may take the text; a refusal rings the field and says why. */
    const takes = () => {
      const why = field?.check?.(input.value.trim()) ?? null;
      input.classList.toggle("is-bad", why !== null);
      if (why !== null) toast({ title: why, body: "", error: true });
      return why === null;
    };
    input.addEventListener("input", () => input.classList.remove("is-bad"));
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      if (takes()) dialog.close(primary);
    });
    dialog.querySelector("form")?.addEventListener("submit", (e) => {
      if (/** @type {HTMLButtonElement | null} */ (e.submitter)?.value === primary && !takes()) e.preventDefault();
    });
    input.focus();
    const dot = input.value.lastIndexOf(".");
    input.setSelectionRange(0, field?.stem && dot > 0 ? dot : input.value.length);
  });
}
