// One question in a dialog: a title, a line, optionally text fields, Cancel and the action (rose when it destroys
// something). Resolves with the one field's text, else the label pressed, or null when canceled. The `.fm-dialog` of
// dialog.css, which every dialog gets by its message card from here, the simple form of core/choose.js; needs
// /css/components.css on the page. Every confirm is this with `rose`; every rename is this with a `field` holding the
// current name, selected, so typing replaces it.
import { COPY } from "./copy-auth.js";
import { ICONS } from "./icons.js";
import { openModal } from "./modal.js";
import { styled } from "./sheet.js";
import { el, icon } from "./ui.js";

await styled("/css/dialog.css");

/**
 * The dialog's message card, which also labels it by `id`: its icon, its title and a line, tinted by a tone.
 * @param {{title: string, line?: string, tone?: "warn" | "danger", mark?: import("../types.js").IconPart[], id?: string}} o
 */
export const messageCard = ({ title, line, tone, mark, id = "ask-title" }) =>
  el("div", { class: `fm-msg${tone ? ` is-${tone}` : ""}` }, [
    ...(mark ? [icon(mark)] : []),
    el("h2", { id }, [title]),
    ...(line ? [el("p", {}, [line])] : []),
  ]);

/** @typedef {{label: string, value?: string, max?: number, email?: boolean}} Field */

/** A question's text field, which must hold something unless `need` is off. @param {Field} o @param {boolean} [need] */
export function textField({ label, value = "", max = 500, email = false }, need = true) {
  const input = el("input", {
    class: email ? "field email" : "field",
    type: email ? "email" : "text",
    ...(email ? { inputmode: "email", autocomplete: "email" } : { autocomplete: "off" }),
    ...(need ? { required: "" } : {}),
    maxlength: String(max),
    autocorrect: "off",
    spellcheck: "false",
    "aria-label": label,
    placeholder: label,
  });
  input.value = value;
  return input;
}

/** @typedef {HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement} Control */

/**
 * @param {object} o
 * @param {string} o.title
 * @param {string} [o.line]
 * @param {string} o.action the button's label
 * @param {string} [o.other] a second answer beside it, drawn alike; Enter then gives neither
 * @param {boolean} [o.rose] the action destroys something, and so does the question unless it has an `other` answer
 * @param {import("../types.js").IconPart[]} [o.mark] what it is about; one that destroys something has the triangle
 * @param {Field} [o.field] required: the action waits for text
 * @param {HTMLElement[]} [o.fields] several instead, each a control or what wraps one: the caller reads them, and hands the
 *   same ones back to ask again as it was typed
 * @param {boolean} [o.light] a tap outside cancels it, where nothing typed would be lost
 * @param {AbortSignal} [o.signal] closes the question unanswered, when the thing it asks about is already settled
 * @returns {Promise<string | null>}
 */
export function ask({ title, line, action, other, rose = false, mark, field, fields, light = false, signal }) {
  return new Promise((resolve) => {
    const parts = fields ?? (field ? [textField(field)] : []);
    const controls = parts.map((p) => /** @type {Control} */ (p.matches(".field") ? p : p.querySelector(".field")));
    for (const c of controls) c.setAttribute("form", "ask-form");
    const button = (/** @type {string} */ label, /** @type {string} */ look, /** @type {string} */ feature) =>
      el("button", { class: `framed ${look}`.trim(), type: "button", "data-feature": feature }, [label]);
    const go = button(action, rose ? "rose" : other ? "" : "fm-ink", "ask-go");
    const answers = other ? [go, button(other, "", "ask-other")] : [go];
    const stop = button(COPY.cancel, "", "ask-cancel");
    stop.value = "cancel";
    const form = el(
      "form",
      { class: "fm-btns", id: "ask-form", method: "dialog" },
      other ? [...answers, stop] : [stop, go],
    );
    const dialog = el(
      "dialog",
      { class: `fm-dialog glass${parts.length > 1 ? " fm-form" : ""}`, "aria-labelledby": "ask-question" },
      [
        // Its own name: a question can open over a dialog that has a message card.
        messageCard({
          title,
          line,
          id: "ask-question",
          ...(rose && !other ? { tone: "danger", mark: ICONS["triangle-alert"] } : { mark }),
        }),
        ...parts,
        form,
      ],
    );
    const sync = () => {
      for (const b of answers)
        b.disabled = controls.some((c) => (c.required && !c.value.trim()) || c.validity?.customError);
    };
    sync();
    dialog.addEventListener("input", sync);
    // Escape, Cancel and any other close answer null; only an answer's own press names itself.
    dialog.addEventListener("close", () => {
      const said = dialog.returnValue;
      resolve(said ? (field && controls[0] ? controls[0].value.trim() : said) : null);
    });
    stop.addEventListener("click", () => dialog.close());
    signal?.addEventListener("abort", () => dialog.close(), { once: true });
    // One answer is the form's own, so Enter gives it; a field that is not right says so itself, in the browser's words.
    if (!other) go.type = "submit";
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!go.disabled) dialog.close(action);
    });
    if (other)
      for (const b of answers)
        b.addEventListener("click", () => form.reportValidity() && dialog.close(b.textContent ?? ""));
    openModal(dialog, { light });
    const first = controls[0];
    // Enter gives the dark button; where something is destroyed, or two answers stand alike, it gives none.
    (first ?? (rose || other ? stop : go)).focus();
    if (first instanceof HTMLInputElement) first.select();
  });
}
