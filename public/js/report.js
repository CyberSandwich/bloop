// Report a file or a link (/report): public, no account. A Screen's link carries `?s=<ref>`; the server maps it to the session, so
// the page never holds a file id or name. A public page's link carries `?item=` or `?page=`, an address visitors have. Turnstile loads on the first focus of a field, never at first paint.

import { lazyTurnstile, sendReport } from "./auth/net.js";
import { refusalLine } from "./auth/rules.js";
import { COPY } from "./core/copy-report.js";
import { fieldError } from "./core/field-error.js";
import { byId, el, focusTitle, setText } from "./core/ui.js";

const form = byId("report-form");
const category = /** @type {HTMLSelectElement} */ (byId("category"));
const detail = /** @type {HTMLTextAreaElement} */ (byId("detail"));
const email = /** @type {HTMLInputElement} */ (byId("email"));
const standing = /** @type {HTMLSelectElement} */ (byId("standing"));
const declared = /** @type {HTMLInputElement} */ (byId("declared"));
const send = /** @type {HTMLButtonElement} */ (byId("send"));
const showError = fieldError(detail, byId("detail-error-text"));
const title = byId("title");
const line = byId("line");
const challenge = lazyTurnstile(byId("captcha"), "report");
const query = new URLSearchParams(location.search);
const ref = query.get("s");
/** What of a public page it is about. An address cut short is left out: the report must not be refused for it. */
const about = ["item", "page"]
  .map((name) => ({ [name]: query.get(name) ?? "" }))
  .find((named) => /^[\w-]{22}$/.test(Object.values(named).join()));
/** One per form view: a resend of the same form is the same report. */
const key = crypto.randomUUID();
let busy = false;

setText(line, ref ? COPY.lineScreen : about ? COPY.linePublic : COPY.line);
if (about) import("./report-public.js").then((m) => m.opened(about, query.get("from") ?? "")).catch(() => {});
/** @param {[string, string][]} list */
const options = (list) => list.map(([value, label]) => el("option", { value }, [label]));
// The person picks the reason, as it decides how soon the report is read.
category.append(...options([["", COPY.choose], ...COPY.categories]));
standing.append(...options([["", COPY.choose], ...COPY.standings]));

function check() {
  send.disabled = busy || !category.value || detail.value.trim() === "";
}
const intimate = () => category.value === "intimate_image";
/** An intimate image of someone under 18 is a child abuse report, and nothing more is asked. */
const child = () => category.value === "child_safety" || (intimate() && standing.value === "under18");
/** Only the person in it, or someone acting for them, is asked for the tick and an address. */
const asks = () => intimate() && standing.value !== "neither" && !child();
function standingFields() {
  byId("standing-field").hidden = !intimate();
  byId("declared-line").hidden = !asks();
  email.required = asks();
  setText(byId("email-label"), asks() ? COPY.emailNeeded : COPY.email);
}
/** The first field of an intimate image report that is still to fill in. */
const missing = () =>
  asks() && ([standing, email].find((field) => !field.value.trim()) ?? (!declared.checked && declared));
/** The lines under the menu: what the reason means, and what to do first where a child is in danger. */
function reasonLines() {
  setText(byId("help"), COPY.help[category.value] ?? "");
  const on = child();
  setText(byId("urgent-text"), on ? COPY.childSafety : "");
  byId("urgent").classList.toggle("is-on", on);
}
reasonLines();
standingFields();
check();

// Back goes to where the form was opened: the room's screen opened it in a tab of its own, so that tab closes; a page of
// this site is one step back. Neither, or a browser that knows neither: the link, to the home page, or to the public page
// it came from (report-public.js).
byId("back").addEventListener("click", (e) => {
  if (ref && history.length === 1) {
    window.close();
    if (window.closed) e.preventDefault();
  } else if ("navigation" in window && window.navigation.canGoBack) {
    e.preventDefault();
    history.back();
  }
});

form.addEventListener("input", () => {
  reasonLines();
  standingFields();
  check();
  showError("");
});
for (const field of [category, detail, email]) field.addEventListener("focus", () => challenge.warm(), { once: true });

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (send.disabled) return;
  const field = missing();
  if (field) {
    showError(COPY.incomplete, field);
    return field.focus();
  }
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
          ...about,
          ...(intimate() ? (child() ? { under18: true } : { standing: standing.value }) : {}),
          ...(asks() ? { declared: true } : {}),
        },
        key,
      )
    : { ok: false, error: "network_blocked" };
  busy = false;
  if (res.ok) {
    form.hidden = true;
    document.body.classList.add("is-ended");
    setText(title, COPY.sentTitle);
    setText(line, child() ? COPY.sentChild : intimate() ? COPY.sentIntimate : COPY.sent);
    return focusTitle(title);
  }
  setText(send, COPY.send);
  check();
  showError(refusalLine(res.error ?? "", COPY.blocked), res.error === "email_invalid" ? email : undefined);
});
