// Report a file (/report): public, no account. A Screen's link carries `?s=<ref>`; the server maps it to the session, so
// the page never holds a file id or name. Turnstile loads on the first focus of a field, never at first paint.

import { lazyTurnstile, sendReport } from "./auth/net.js";
import { refusalLine } from "./auth/rules.js";
import { COPY } from "./core/copy-report.js";
import { ariaFlag, byId, el, focusTitle, setText } from "./core/ui.js";

const form = byId("report-form");
const category = /** @type {HTMLSelectElement} */ (byId("category"));
const detail = /** @type {HTMLTextAreaElement} */ (byId("detail"));
const email = /** @type {HTMLInputElement} */ (byId("email"));
const send = /** @type {HTMLButtonElement} */ (byId("send"));
const urgent = byId("urgent");
const errorLine = byId("detail-error");
const title = byId("title");
const line = byId("line");
const challenge = lazyTurnstile(byId("captcha"), "report");
const ref = new URLSearchParams(location.search).get("s");
/** One per form view: a resend of the same form is the same report. */
const key = crypto.randomUUID();
let busy = false;

setText(line, ref ? COPY.lineScreen : COPY.line);
category.append(...COPY.categories.map(([value, label]) => el("option", { value }, [label])));
detail.placeholder = COPY.detail;
email.placeholder = COPY.email;

/** @param {string} text */
function showError(text) {
  setText(byId("detail-error-text"), text);
  errorLine.classList.toggle("is-on", text !== "");
  ariaFlag(detail, "aria-invalid", text !== "");
}
function check() {
  send.disabled = busy || detail.value.trim() === "";
}
function urgentLine() {
  const on = category.value === "child_safety";
  setText(byId("urgent-text"), on ? COPY.childSafety : "");
  urgent.classList.toggle("is-on", on);
}
urgentLine();
check();

form.addEventListener("input", () => {
  urgentLine();
  check();
  showError("");
});
for (const field of [category, detail, email]) field.addEventListener("focus", () => challenge.warm(), { once: true });

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (send.disabled) return;
  busy = true;
  send.disabled = true;
  setText(send, COPY.sending);
  const token = await challenge.token();
  const res = token
    ? await sendReport(
        {
          category: category.value,
          detail: detail.value.trim(),
          turnstile: token,
          ...(email.value.trim() ? { email: email.value.trim() } : {}),
          ...(ref ? { s: ref } : {}),
        },
        key,
      )
    : { ok: false, error: "network_blocked" };
  busy = false;
  if (res.ok) {
    form.hidden = true;
    setText(title, COPY.sentTitle);
    setText(line, category.value === "child_safety" ? COPY.sentChild : COPY.sent);
    return focusTitle(title);
  }
  setText(send, COPY.send);
  check();
  showError(refusalLine(res.error ?? "", COPY.blocked));
});
