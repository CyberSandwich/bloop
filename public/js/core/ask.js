// One question in a dialog: a title, a line, optionally one text field, Cancel and the action (rose when it destroys
// something). Resolves with the typed text ("" when there is no field), or null when canceled. The same `.leave` card
// as the screen's End Session question; needs /css/components.css on the page. Every confirm is this with `rose`; every
// rename is this with a `field` holding the current name, selected, so typing replaces it.
import { COPY } from "./copy-auth.js";
import { openModal } from "./modal.js";
import { el } from "./ui.js";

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
    const go = el("button", { class: `btn ${rose ? "rose" : "primary"}`, type: "submit", "data-feature": "ask-go" }, [
      action,
    ]);
    const stop = el("button", { class: "btn secondary", type: "button", "data-feature": "ask-cancel" }, [COPY.cancel]);
    const form = el("form", { class: "buttons", method: "dialog" }, [stop, go]);
    const dialog = el("dialog", { class: "leave glass glass-pane", "aria-labelledby": "ask-title" }, [
      el("h2", { id: "ask-title" }, [title]),
      ...(line ? [el("p", {}, [line])] : []),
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
