// The code step every sign-in path shares (sign-in, invite, reauth, email change): one field, digits only, shown in two
// groups of 3, over the buttons Log In has. The 6th digit and a pasted code send by themselves, so the dark button is Paste,
// and none where this browser cannot paste for a page; a whole code that could not be sent stands with the one that sends.
// The light one is a new code, there once it can be had.

import { COPY } from "../core/copy-auth.js";
import { CODE } from "../core/copy-code-step.js";
import { fieldError } from "../core/field-error.js";
import { headOf } from "../core/head.js";
import { openModal } from "../core/modal.js";
import { regroup } from "../core/regroup.js";
import { styled } from "../core/sheet.js";
import { toast } from "../core/toast.js";
import { el, within } from "../core/ui.js";
import { clipboardText, codeFailure, digitsOf, grouped, LENGTH, TTL_MS, WAIT_MS } from "./code-rules.js";
import { failed } from "./notify.js";
import { isTransport } from "./rules.js";
import { AGAIN, LOG_IN, MAIL, way } from "./way.js";

/** A stylesheet that stalls must not hold the field, or a step-up: past this the step shows, and is dressed when it lands. */
const SHEET_WAIT_MS = 2000;
await within(Promise.all(["code-step", "head", "dialog"].map((name) => styled(`/css/${name}.css`))), SHEET_WAIT_MS);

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
 * @param {() => Promise<{ok: boolean, error?: string, value?: any}>} [o.resend] asks for a new code; none for a code an app makes
 * @param {string} [o.label] the field's name
 * @param {number} [o.expiresAt]
 * @param {string} [o.go] the dark button's words where it sends
 * @param {HTMLElement} [o.before] what a code agrees to, under the card, heard with the field: focus goes straight there
 * @param {(make: () => void) => void} [o.move] makes a button come or go, so what holds the step can take its new height with it
 */
export function codeStep({
  submit,
  done,
  resend,
  label = CODE.codeLabel,
  expiresAt = resend ? Date.now() + TTL_MS : Number.POSITIVE_INFINITY,
  go = CODE.goOn,
  before,
  move = (make) => make(),
}) {
  const field = el("input", {
    class: "field code",
    type: "text",
    inputmode: "numeric",
    autocomplete: "one-time-code",
    autocorrect: "off",
    spellcheck: "false",
    "aria-label": label,
    placeholder: CODE.codeHint,
    ...(before ? { "aria-describedby": before.id } : {}),
  });
  const paste = way(CODE.paste, PASTE, "code-paste", true);
  const enter = way(go, LOG_IN, "code-send", true);
  enter.type = "submit";
  let canPaste = Boolean(navigator.clipboard?.readText);
  paste.hidden = !canPaste;
  enter.hidden = true;
  const again = way(CODE.codeNew, AGAIN, "code-resend");
  const node = el("form", { class: "code-step", novalidate: "" }, [
    el("div", { class: "ways" }, [
      el("div", { class: "code-box" }, [field]),
      paste,
      enter,
      ...(resend ? [again] : []),
      ...(before ? [before] : []),
    ]),
  ]);
  let tries = 0;
  let busy = false;
  /** The code last refused: sent again it would only use up a try. */
  let refused = "";
  const failure = () => codeFailure({ tries, expiresAt, now: Date.now() });
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  const showError = fieldError(field);
  /** Which of the two the dark button is. @param {boolean} [whole] a whole code stands there unsent */
  function lead(whole = false) {
    const pastes = canPaste && !whole;
    if (enter.hidden !== whole && paste.hidden !== pastes) return;
    move(() => {
      enter.hidden = !whole;
      paste.hidden = !pastes;
    });
  }
  /** New Code is there once it can be had, and not before. */
  function hold() {
    const readyAt = Date.now() + WAIT_MS;
    again.hidden = true;
    // By the clock, as a sleeping computer stops a timer.
    const look = () => {
      if (Date.now() < readyAt) timer = setTimeout(look, 1000);
      else
        move(() => {
          again.hidden = false;
        });
    };
    look();
  }
  if (resend) hold();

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
    // The step was left, or ended by this answer, which has said so itself.
    if (!node.isConnected) return;
    if (isTransport(res.error ?? "")) {
      failed(res, COPY.fail.service_down);
      lead(true);
    } else if (res.error !== "reauth_required") {
      tries += 1;
      refused = code;
      // The next try starts in an empty field: digits left selected stood there as a gray block.
      field.value = "";
      lead();
      showError(failure());
    }
    field.focus();
  }
  field.addEventListener("input", () => {
    const d = digitsOf(regroup(field, (raw) => grouped(digitsOf(raw))));
    if (d.length < LENGTH) {
      lead();
      return showError("");
    }
    if (busy) return;
    if (d === refused) showError(failure());
    else send(d);
  });
  // A clipboard that refuses is not asked again: the field still takes a pasted code.
  paste.addEventListener("click", async () => {
    const text = await clipboardText(navigator.clipboard);
    if (text === null) {
      canPaste = false;
      lead();
    } else if (!digitsOf(text)) showError(CODE.pasteNone);
    else if (!busy) {
      field.value = text;
      field.dispatchEvent(new Event("input"));
    }
    field.focus();
  });
  node.addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy) return;
    const d = digitsOf(field.value);
    if (d.length === LENGTH && d !== refused) return void send(d);
    showError(d.length === LENGTH ? failure() : CODE.codeShort);
    field.focus();
  });
  again.addEventListener("click", async () => {
    if (!resend) return;
    again.disabled = true;
    const sent = await resend();
    again.disabled = false;
    // A page that ended the step on this answer has said so itself.
    if (!node.isConnected) return;
    if (!sent.ok) return failed(sent, COPY.fail.service_down);
    expiresAt = Date.now() + TTL_MS;
    tries = 0;
    refused = "";
    field.value = "";
    lead();
    showError("");
    move(hold);
    // The server may answer well and yet mail nobody now: the step's line says that.
    if (sent.value?.codes !== "none") toast({ title: CODE.codeAgain, body: CODE.codeSpam, tone: "success" });
    field.focus();
  });

  return {
    node,
    focus: () => field.focus(),
    destroy: () => {
      clearTimeout(timer);
      showError("");
      node.remove();
    },
  };
}

/**
 * The code step in a modal over a page: Log In's head, the field and Cancel. A canceled or escaped dialog changes nothing.
 * @param {object} o
 * @param {string} o.title
 * @param {string} o.line the address the code went to
 * @param {Parameters<typeof codeStep>[0]["submit"]} o.submit
 * @param {Parameters<typeof codeStep>[0]["resend"]} o.resend
 * @returns {Promise<any>} the accepted answer, or null where the dialog was closed without one; once it is gone
 */
export function codeDialog({ title, line, submit, resend }) {
  const head = headOf({ mark: MAIL, title, line });
  /** @type {HTMLElement} */ (head.children[1]).id = "ask-title";
  const cancel = el("button", { class: "framed", type: "button", "data-feature": "code-cancel" }, [COPY.cancel]);
  const dialog = /** @type {HTMLDialogElement} */ (
    el("dialog", { class: "fm-dialog glass", "aria-labelledby": "ask-title" }, [])
  );
  /** The accepted answer, handed on once the dialog has closed. @type {any} */
  let accepted = null;
  const code = codeStep({
    submit,
    resend,
    done: (res) => {
      accepted = res;
      dialog.close();
    },
  });
  dialog.append(head, code.node, el("div", { class: "fm-btns" }, [cancel]));
  cancel.addEventListener("click", () => dialog.close());
  const closed = new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      code.destroy();
      resolve(accepted);
    });
  });
  openModal(dialog, { light: false });
  code.focus();
  return closed;
}
