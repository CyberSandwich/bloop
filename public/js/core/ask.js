// One question in a dialog: a title, a line, optionally one text field, Cancel and the action (rose when it destroys
// something). Resolves with the typed text ("" when there is no field), or null when canceled. The `.fm-dialog` of
// components.css, the simple form of core/choose.js; needs /css/components.css on the page. Every confirm is this with
// `rose`; every rename is this with a `field` holding the current name, selected, so typing replaces it.
import { COPY } from "./copy-auth.js";
import { openModal } from "./modal.js";
import { el, icon } from "./ui.js";

/**
 * The dialog's message card, which also labels it: its title, a line, and a tone's icon.
 * @param {{title: string, line?: string, tone?: "warn" | "danger", mark?: import("../types.js").IconPart[]}} o
 */
export const messageCard = ({ title, line, tone, mark }) =>
  el("div", { class: `fm-msg${tone ? ` is-${tone}` : ""}` }, [
    ...(tone && mark ? [icon(mark)] : []),
    el("h2", { id: "ask-title" }, [title]),
    ...(line ? [el("p", {}, [line])] : []),
  ]);

/**
 * @param {object} o
 * @param {string} o.title
 * @param {string} [o.line]
 * @param {string} o.action the button's label, which is also the feature id's tail
 * @param {boolean} [o.rose]
 * @param {{label: string, value?: string, max?: number, email?: boolean}} [o.field] required: the action waits for text
 * @param {AbortSignal} [o.signal] closes the question unanswered, when the thing it asks about is already settled
 * @returns {Promise<string | null>}
 */
export function ask({ title, line, action, rose = false, field, signal }) {
  return new Promise((resolve) => {
    const input = field
      ? el("input", {
          class: field.email ? "field email" : "field",
          type: field.email ? "email" : "text",
          ...(field.email ? { inputmode: "email", autocomplete: "email" } : { autocomplete: "off" }),
          maxlength: String(field.max ?? 500),
          autocorrect: "off",
          spellcheck: "false",
          "aria-label": field.label,
        })
      : null;
    if (input) input.value = field?.value ?? "";
    const go = el(
      "button",
      { class: `framed ${rose ? "rose" : "fm-ink"}`, type: "submit", "data-feature": "ask-go" },
      [action],
    );
    const stop = el("button", { class: "framed", type: "button", "data-feature": "ask-cancel" }, [COPY.cancel]);
    const form = el("form", { class: "fm-btns", method: "dialog" }, [stop, go]);
    const dialog = el("dialog", { class: "fm-dialog glass", "aria-labelledby": "ask-title" }, [
      messageCard({ title, line, tone: rose ? "danger" : undefined }),
      ...(input ? [input] : []),
      form,
    ]);
    const sync = () => {
      go.disabled = input !== null && input.value.trim() === "";
    };
    sync();
    input?.addEventListener("input", sync);
    // Escape, Cancel and any other close answer null; only the action's submit answers.
    dialog.addEventListener("close", () => resolve(dialog.returnValue ? (input ? input.value.trim() : "") : null));
    stop.addEventListener("click", () => dialog.close());
    signal?.addEventListener("abort", () => dialog.close(), { once: true });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!go.disabled) dialog.close("go");
    });
    openModal(dialog, { light: false });
    (input ?? stop).focus();
    input?.select();
  });
}
