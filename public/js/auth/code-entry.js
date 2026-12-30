// The code step every sign-in path shares (sign-in, invite, reauth, email change): one field, digits only, shown in two
// groups of 3. The 6th digit or a pasted code submits; there is no button. The line under it counts down to a new code, and
// then says what to do when none came.

import { messageCard } from "../core/ask.js";
import { COPY } from "../core/copy-auth.js";
import { CODE } from "../core/copy-code-step.js";
import { openModal } from "../core/modal.js";
import { styled } from "../core/sheet.js";
import { ariaFlag, el, icon, setText, within } from "../core/ui.js";
import { clipboardText, clock, codeFailure, digitsOf, grouped, LENGTH, TTL_MS, WAIT_MS } from "./code-rules.js";
import { failed } from "./notify.js";
import { isTransport } from "./rules.js";

/** A stylesheet that stalls must not hold the field, or a step-up: past this the step shows, and is dressed when it lands. */
const SHEET_WAIT_MS = 2000;
await within(styled("/css/code-step.css"), SHEET_WAIT_MS);

const ALERT = ["m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3", "M12 9v4", "M12 17h.01"];

/** Lucide's clipboard-paste, as /code inlines it (code.html). @type {import("../types.js").IconPart[]} */
const PASTE = [
  "M11 14h10",
  "M16 4h2a2 2 0 0 1 2 2v1.344",
  "m17 18 4-4-4-4",
  "M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 1.793-1.113",
  ["rect", { x: "8", y: "2", width: "8", height: "4", rx: "1" }],
];

/**
 * @param {object} o
 * @param {(code: string) => Promise<{ok: boolean, error?: string}>} o.submit the code, answered by the route
 * @param {(res: any) => void} o.done a code was accepted, with the route's answer
 * @param {() => Promise<{ok: boolean, error?: string}>} o.resend asks for a new code
 * @param {number} [o.expiresAt]
 * @param {HTMLElement} [o.before] a line over the field, heard with it: focus goes straight to the field
 * @param {HTMLElement} [o.other] another way on, beside the wait and then the new code
 */
export function codeStep({ submit, done, resend, expiresAt = Date.now() + TTL_MS, before, other }) {
  const field = el("input", {
    class: "field code",
    type: "text",
    inputmode: "numeric",
    autocomplete: "one-time-code",
    autocorrect: "off",
    spellcheck: "false",
    "aria-label": CODE.codeLabel,
    "aria-describedby": `${before ? `${before.id} ` : ""}code-sends code-error`,
  });
  const text = el("span", { id: "code-error-text" });
  const error = el("p", { class: "field-error", id: "code-error", "aria-live": "polite" }, [icon(ALERT), text]);
  const wait = el("span");
  const again = el("button", { class: "btn text", type: "button", "data-feature": "code-resend", hidden: "" }, [
    CODE.codeNew,
  ]);
  const paste = el(
    "button",
    { class: "paste", type: "button", "aria-label": CODE.paste, "data-feature": "code-paste" },
    [icon(PASTE)],
  );
  paste.hidden = !navigator.clipboard?.readText;
  const none = el("p", { class: "small code-none", hidden: "" }, [CODE.codeNone]);
  const node = el("form", { class: "code-step", novalidate: "" }, [
    ...(before ? [before] : []),
    el("div", { class: "paste-row" }, [field, paste]),
    // One row for both: a wrong code's error takes the line's place.
    el("div", { class: "code-note" }, [el("p", { class: "small", id: "code-sends" }, [CODE.codeSends]), error]),
    none,
    el("p", { class: "small code-line" }, [wait, again, ...(other ? [other] : [])]),
  ]);
  let tries = 0;
  let busy = false;
  /** The code last refused: sent again it would only use up a try. */
  let refused = "";
  const failure = () => codeFailure({ tries, expiresAt, now: Date.now() });
  let readyAt = Date.now() + WAIT_MS;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  const showError = (/** @type {string} */ line) => {
    setText(text, line);
    error.classList.toggle("is-on", line !== "");
    ariaFlag(field, "aria-invalid", line !== "");
  };
  function tick() {
    const left = readyAt - Date.now();
    again.hidden = none.hidden = left > 0;
    wait.hidden = left <= 0;
    if (left > 0) {
      setText(wait, CODE.codeWait(clock(left)));
      timer = setTimeout(tick, 1000);
    }
  }
  tick();

  async function send(/** @type {string} */ code) {
    busy = true;
    field.readOnly = true;
    showError("");
    const res = await submit(code);
    busy = false;
    field.readOnly = false;
    if (res.ok) {
      clearTimeout(timer);
      return done(res);
    }
    if (isTransport(res.error ?? "")) failed(res, COPY.fail.service_down);
    else if (res.error !== "reauth_required") {
      tries += 1;
      refused = code;
      showError(failure());
    }
    // A wrong code leaves the digits selected, so the next try types over them.
    field.focus();
    field.select();
  }
  field.addEventListener("input", () => {
    const d = digitsOf(field.value);
    field.value = grouped(d);
    if (d.length < LENGTH) return showError("");
    if (busy) return;
    if (d === refused) showError(failure());
    else send(d);
  });
  // Hidden when the clipboard is missing or refused: the field still takes a pasted code.
  paste.addEventListener("click", async () => {
    const text = await clipboardText(navigator.clipboard);
    if (text === null) paste.hidden = true;
    else {
      field.value = text;
      field.dispatchEvent(new Event("input"));
    }
    field.focus();
  });
  node.addEventListener("submit", (e) => e.preventDefault());
  again.addEventListener("click", async () => {
    again.disabled = true;
    const sent = await resend();
    again.disabled = false;
    // A page that ended the step on this answer has said so itself.
    if (!node.isConnected) return;
    if (!sent.ok) return failed(sent, COPY.fail.service_down);
    expiresAt = Date.now() + TTL_MS;
    tries = 0;
    refused = "";
    readyAt = Date.now() + WAIT_MS;
    field.value = "";
    showError("");
    tick();
    field.focus();
  });

  return {
    node,
    focus: () => field.focus(),
    destroy: () => {
      clearTimeout(timer);
      node.remove();
    },
  };
}

/**
 * The code step in a modal over a page: the title, the field and Cancel. A canceled or escaped dialog changes nothing.
 * @param {object} o
 * @param {string} o.title
 * @param {Parameters<typeof codeStep>[0]["submit"]} o.submit
 * @param {Parameters<typeof codeStep>[0]["resend"]} o.resend
 * @param {(res: any) => void} o.done runs once, after the dialog is gone
 * @returns {HTMLDialogElement}
 */
export function codeDialog({ title, submit, resend, done }) {
  const cancel = el("button", { class: "framed", type: "button", "data-feature": "code-cancel" }, [COPY.cancel]);
  const dialog = /** @type {HTMLDialogElement} */ (
    el("dialog", { class: "fm-dialog glass", "aria-labelledby": "ask-title" }, [])
  );
  /** The accepted answer, handed on once the dialog has closed. @type {any} */
  let accepted;
  const code = codeStep({
    submit,
    resend,
    done: (res) => {
      accepted = res;
      dialog.close();
    },
  });
  dialog.append(messageCard({ title }), code.node, el("div", { class: "fm-btns" }, [cancel]));
  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    code.destroy();
    if (accepted) done(accepted);
  });
  openModal(dialog, { light: false });
  code.focus();
  return dialog;
}
