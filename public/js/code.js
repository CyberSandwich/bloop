// Typed code entry (/code): for a phone whose camera did not open the link.

import { createApi } from "./core/api.js";
import { TYPED_LETTERS, TYPED_PASTE, typedError } from "./core/copy-code.js";
import { fieldError } from "./core/field-error.js";
import { PID_KEY, pidStore } from "./core/store.js";
import { typedCode, typedValid } from "./core/typed.js";
import { byId, focusTitle, isFramed, setText } from "./core/ui.js";
import { ERRORS } from "./shared/errors.js";

const api = createApi();
const store = pidStore();

const form = byId("code-form");
const input = /** @type {HTMLInputElement} */ (byId("code"));
const go = /** @type {HTMLButtonElement} */ (byId("go"));
const showError = fieldError(input, byId("code-error-text"));
let busy = false;

function check() {
  const formatted = typedCode(input.value);
  if (formatted !== input.value) input.value = formatted;
  go.disabled = typedValid(input.value) === null || busy;
  // The alphabet leaves out the look-alikes: say so as soon as one is typed.
  showError(/[01ILOU]/.test(input.value) ? TYPED_LETTERS : "");
}
input.addEventListener("input", check);
// A code typed, pasted or restored before this module ran fired no input event this listener heard: read it once.
check();

// Paste is a rare path: its module loads on the first tap. A load that fails says so on the sentence row.
const paste = byId("paste");
paste.hidden = !navigator.clipboard?.readText;
paste.addEventListener("click", () => {
  const tapped = input.value;
  import("./core/paste.js").then(
    (m) => m.pasteInto(input, check, showError, tapped),
    () => showError(TYPED_PASTE),
  );
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const code = typedValid(input.value);
  if (!code || busy) return;
  busy = true;
  go.disabled = true;
  const res = await api.post("/api/claim", { code });
  busy = false;
  if (res.ok) {
    store.set(PID_KEY, res.value.pid);
    location.assign("/a");
    return;
  }
  // Signed out: on to /a as a scanned code arrives there, which offers Log In and keeps the code.
  if (res.error === "auth_required") {
    location.assign(`/a?c=${code}`);
    return;
  }
  go.disabled = typedValid(input.value) === null;
  showError(typedError(ERRORS[res.error].phone ?? "error"));
  input.focus();
});

if (isFramed()) {
  form.hidden = true;
  setText(byId("title"), typedError("framed"));
  focusTitle(byId("title"));
}
