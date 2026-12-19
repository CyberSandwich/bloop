// The code step every sign-in path shares (sign-in, invite, reauth, email change): one field, digits only, shown in two
// groups of 3. The 6th digit or a pasted code submits; there is no button. The line under it counts down to a new code.

import { messageCard } from "../core/ask.js";
import { COPY } from "../core/copy-auth.js";
import { openModal } from "../core/modal.js";
import { ariaFlag, el, icon, setText } from "../core/ui.js";
import { failed } from "./notify.js";
import { clipboardText, clock, codeFailure, digitsOf, grouped, isTransport, LENGTH, TTL_MS, WAIT_MS } from "./rules.js";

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
 */
export function codeStep({ submit, done, resend, expiresAt = Date.now() + TTL_MS }) {
  const field = el("input", {
    class: "field code",
    type: "text",
    inputmode: "numeric",
    autocomplete: "one-time-code",
    autocorrect: "off",
    spellcheck: "false",
    "aria-label": COPY.codeLabel,
    "aria-describedby": "code-error",
  });
  const text = el("span", { id: "code-error-text" });
  const error = el("p", { class: "field-error", id: "code-error", "aria-live": "polite" }, [icon(ALERT), text]);
  const wait = el("span");
  const again = el("button", { class: "btn text", type: "button", "data-feature": "code-resend", hidden: "" }, [
    COPY.codeNew,
  ]);
  const paste = el(
    "button",
    { class: "paste", type: "button", "aria-label": COPY.paste, "data-feature": "code-paste" },
    [icon(PASTE)],
  );
  paste.hidden = !navigator.clipboard?.readText;
  const node = el("form", { class: "code-step", novalidate: "" }, [
    el("div", { class: "paste-row" }, [field, paste]),
    error,
    el("p", { class: "small code-line" }, [wait, again]),
  ]);
  let tries = 0;
  let busy = false;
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
    again.hidden = left > 0;
    wait.hidden = left <= 0;
    if (left > 0) {
      setText(wait, COPY.codeWait(clock(left)));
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
    else {
      tries += 1;
      showError(codeFailure({ tries, expiresAt, now: Date.now() }));
    }
    // A wrong code leaves the digits selected, so the next try types over them.
    field.focus();
    field.select();
  }
  field.addEventListener("input", () => {
    const d = digitsOf(field.value);
    field.value = grouped(d);
    if (d.length === LENGTH && !busy) send(d);
    else if (d.length < LENGTH) showError("");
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
    if (!sent.ok) return failed(sent, COPY.fail.service_down);
    expiresAt = Date.now() + TTL_MS;
    tries = 0;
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
}
