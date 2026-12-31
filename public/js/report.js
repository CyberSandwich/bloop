// Report a file or a link (/report): public, no account. A Screen's link carries `?s=<ref>` and `&on=`, its session and item; the
// server finds the file by them, so the page never holds a file id or name. A public page's link carries `?item=` or `?page=`, an address visitors have. Turnstile loads on the first focus of a field, never at first paint.
// What sends is report-send.js.

import { stepBack } from "./core/back.js";
import { COPY } from "./core/copy-report.js";
import { fieldError } from "./core/field-error.js";
import { headOf } from "./core/head.js";
import { ICONS } from "./core/icons.js";
import { ariaFlag, byId, el, focusTitle, setText } from "./core/ui.js";
import { arrange } from "./report-fit.js";
import { normalizeEmail } from "./shared/email.js";

const form = byId("report-form");
const category = /** @type {HTMLSelectElement} */ (byId("category"));
const detail = /** @type {HTMLTextAreaElement} */ (byId("detail"));
const email = /** @type {HTMLInputElement} */ (byId("email"));
const standing = /** @type {HTMLSelectElement} */ (byId("standing"));
const declared = /** @type {HTMLInputElement} */ (byId("declared"));
const send = /** @type {HTMLButtonElement} */ (byId("send"));
const sendText = byId("send-text");
const showError = fieldError(detail);
import("./core/toast-place.js").then((m) => m.keepClear(byId("main"))).catch(() => {});
const title = byId("title");
const line = byId("line");
/** @type {ReturnType<typeof import("./report-send.js").reportSender> | undefined} */
let sender;
const query = new URLSearchParams(location.search);
// A Screen's link cut short is left out too, as below.
const ref = /^[\w-]{22}$/.exec(query.get("s") ?? "")?.[0];
const on = query.get("on") ?? "";
/** What of a public page it is about. An address cut short is left out: the report must not be refused for it. */
const about = ["item", "page"]
  .map((name) => ({ [name]: query.get(name) ?? "" }))
  .find((named) => /^[\w-]{22}$/.test(Object.values(named).join()));
let busy = false;
/** Sending for longer than this, the head's line says so. */
const SLOW_MS = 4000;

// Where and when are known to the server when a Screen or a public page led here.
if (ref || about) detail.placeholder = detail.ariaLabel = COPY.detailKnown;

/** The head's line while the chosen reason has none of its own. */
let base = ref ? COPY.lineScreen : about ? COPY.linePublic : COPY.line;
const say = () => setText(line, COPY.help[category.value] ?? base);
if (about)
  import("./report-public.js")
    .then((m) =>
      m.opened(about, query.get("from") ?? "", (named) => {
        base = named;
        say();
        arrange();
      }),
    )
    .catch(() => {});
const intimate = () => category.value === "intimate_image";
/** An intimate image of someone under 18 is a child abuse report, and nothing more is asked. */
const child = () => category.value === "child_safety" || (intimate() && standing.value === "under18");
/** Only the person in it, or someone acting for them, is asked for the tick and an address. */
const asks = () => intimate() && ["self", "acting"].includes(standing.value);
function standingFields() {
  byId("standing-field").hidden = !intimate();
  byId("declared-line").hidden = !asks();
  email.required = asks();
  email.placeholder = email.ariaLabel = asks() ? COPY.emailNeeded : COPY.email;
}
/** An address is there and is none, by the rule the server has too. */
const misspelled = () => email.value.trim() !== "" && !normalizeEmail(email.value.trim());
/**
 * The first field still to fill in, as they stand on the page, and what says so.
 * @returns {[string | [string, string], HTMLElement] | undefined}
 */
function missing() {
  if (!category.value) return [COPY.reasonNeeded, category];
  if (intimate() && !standing.value) return [COPY.whoNeeded, standing];
  if (!detail.value.trim()) return [COPY.detailNeeded, detail];
  if (asks() && !email.value.trim()) return [COPY.addressNeeded, email];
  if (misspelled()) return [COPY.emailInvalid, email];
  if (asks() && !declared.checked) return [COPY.tickNeeded, declared];
}
/** The head's line says what the reason means; under the head, what to do first where a child is in danger. */
function reasonLines() {
  say();
  const urgent = byId("urgent");
  if (child() === urgent.hasChildNodes()) return;
  if (!child()) return urgent.replaceChildren();
  const { call, ...says } = COPY.childSafety;
  const warning = headOf({ mark: ICONS["triangle-alert"], ...says, tone: "warning" });
  warning.querySelector("strong")?.append(" ", el("a", { href: "tel:999" }, [call]));
  warning.classList.add("plate");
  urgent.replaceChildren(warning);
}
reasonLines();
standingFields();
arrange();
// Send is offered once what sends is here. Should it not come, the line under the form stays and says what to do, and
// it is asked for again as a field is focused or the network returns.
function fetchSender() {
  import("./report-send.js")
    .then((m) => {
      if (sender) return;
      sender = m.reportSender(byId("captcha"));
      byId("no-script").remove();
      send.disabled = false;
      // Where the line was on show, it took room.
      arrange();
    })
    .catch(() => {});
}
fetchSender();
addEventListener("online", () => sender || fetchSender());

// Back goes to where the form was opened: the room's screen opened it in a tab of its own, so that tab closes; a page of
// this site is one step back. Neither, or a browser that knows neither: the link, to the home page, or to the public page
// it came from (report-public.js).
stepBack(byId("back"), () => {
  if (!ref || history.length !== 1) return false;
  window.close();
  return window.closed;
});

/** What decides how much the form asks for. */
const asked = () => `${category.value} ${standing.value}`;
let stood = asked();
/** The address has been found wrong, and has not been touched since. */
let wrong = false;
form.addEventListener("input", (e) => {
  reasonLines();
  standingFields();
  if (asked() !== stood) arrange();
  stood = asked();
  // What the toast said goes with any input; the address stays red until it is itself changed.
  showError("");
  if (e.target === email) wrong = false;
  ariaFlag(email, "aria-invalid", wrong);
});
// As Log In's: red as the field is left, the words only at Send.
email.addEventListener("change", () => {
  wrong = misspelled();
  ariaFlag(email, "aria-invalid", wrong);
});
for (const field of [category, detail, email])
  field.addEventListener("focus", () => (sender ? sender.warm() : fetchSender()));

/** What is filled in takes no input while it is on its way. */
function hold(/** @type {boolean} */ on) {
  for (const id of ["about-it", "email", "declared-line"]) byId(id).inert = on;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (busy || !sender) return;
  const gap = missing();
  if (gap) {
    const [words, field] = gap;
    if (field === email && misspelled()) wrong = true;
    field.focus();
    return showError(words, field);
  }
  // Nothing is missing any more: what said so goes.
  showError("");
  // What goes is what was just checked, so it is read now and the fields hold still until the answer.
  const report = {
    category: category.value,
    detail: detail.value.trim(),
    ...(email.value.trim() ? { email: email.value.trim() } : {}),
    ...(ref ? { s: ref } : {}),
    ...(/^\d{1,15}\.i\d{1,6}$/.test(on) ? { on } : {}),
    ...about,
    ...(intimate() ? (child() ? { under18: true } : { standing: standing.value }) : {}),
    ...(asks() ? { declared: true } : {}),
  };
  const thanks = child() ? COPY.sentChild : asks() ? COPY.sentIntimate : COPY.sent;
  const at = /** @type {HTMLElement | null} */ (document.activeElement);
  busy = true;
  send.disabled = true;
  hold(true);
  setText(sendText, COPY.sending);
  const slow = setTimeout(() => setText(line, COPY.slow), SLOW_MS);
  const res = await sender.send(report);
  clearTimeout(slow);
  say();
  busy = false;
  hold(false);
  if (res.ok) {
    // A failed try's toast stays until told: the report it spoke of is now in.
    import("./core/toast.js").then((m) => m.solved()).catch(() => {});
    form.hidden = true;
    byId("urgent").replaceChildren();
    document.body.classList.add("is-ended");
    arrange();
    headOf({ mark: ICONS.check, title: COPY.sentTitle, line: thanks, tone: "success" }, byId("head"));
    return focusTitle(title);
  }
  setText(sendText, COPY.send);
  send.disabled = false;
  if (/** @type {string} */ (res.error) !== "email_invalid") {
    at?.focus();
    return sender.failed(res, COPY.failed);
  }
  wrong = true;
  email.focus();
  showError(COPY.emailInvalid, email);
});
