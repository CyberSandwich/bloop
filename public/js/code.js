// Typed code entry (/code): for a phone whose camera did not open the link. One field and one button under it, Paste: the
// sixth character, and a code pasted whole, go on by themselves. Continue is there only for a code that could not be sent.

import { createApi } from "./core/api.js";
import { stepBack } from "./core/back.js";
import { cardFit } from "./core/card-fit.js";
import {
  JUDGED,
  TYPED_CHECKING,
  TYPED_FIRST,
  TYPED_FRAMED,
  TYPED_GO,
  TYPED_LETTERS,
  TYPED_PASTE,
  TYPED_SHORT,
  typedError,
} from "./core/copy-code.js";
import { byId, focusTitle, isFramed, reloadOnRestore, setText } from "./core/dom.js";
import { fieldError } from "./core/field-error.js";
import { regroup } from "./core/regroup.js";
import { PID_KEY, pidStore } from "./core/store.js";
import { pastedCode, pastedLink, typedCode, typedStart, typedValid } from "./core/typed.js";
import { ERRORS, OFFLINE_TOAST } from "./shared/errors.js";
import { joinCode, joinPath } from "./shared/join.js";
import { MINUTE_MS } from "./shared/units.js";

/** The next page did not come: the field takes a code again. */
const LEAVE_MS = 10_000;

const api = createApi();
const store = pidStore();
import("./join/old-seat.js").then((m) => m.dropOld()).catch(() => {});

const form = byId("code-form");
const input = /** @type {HTMLInputElement} */ (byId("code"));
const go = /** @type {HTMLButtonElement} */ (byId("go"));
const goText = byId("go-text");
const paste = byId("paste");
const showError = fieldError(input);
import("./core/toast-place.js").then((m) => m.keepClear(byId("main"))).catch(() => {});
stepBack(byId("back"));
byId("no-script").remove();
let busy = false;
/** A clipboard that refuses is not asked again: the field still takes a pasted code. */
let canPaste = Boolean(navigator.clipboard?.readText);
/** The last code sent and its key: from an account the same code again is the same claim, so a lost answer is told again (REL-14). */
let sent = { code: "", key: "" };
/** The code last refused, and why: it is told again, not asked again. @type {{code: string, words: import("./core/field-error.js").Words}} */
let refused = { code: "", words: "" };
/** What the field held when it was last looked at, and since when. */
let held = "";
let heldAt = 0;
/** The network came back, and the code that stands there has not gone by itself for it. */
let back = false;
let resent = false;

const arrange = cardFit(byId("head"), 184);

/** The one button: Paste, if the browser can; the other only while a code is on its way, or stands whole and unsent. */
function lead() {
  const sends = busy || typedValid(input.value) !== null;
  const pastes = !sends && canPaste;
  if (go.hidden !== sends && paste.hidden !== pastes) return;
  go.hidden = !sends;
  paste.hidden = !pastes;
  arrange();
}

/** What is wrong with a code as far as it is typed: a look-alike no code has, or a letter none starts with; "" for nothing. */
const wrong = () => (/[01ILOU]/.test(input.value) ? TYPED_LETTERS : typedStart(input.value) ? "" : TYPED_FIRST);

/** Reads the field. @returns {boolean} whether it holds something else than before */
function check() {
  const formatted = regroup(input, typedCode);
  const changed = formatted !== held;
  if (changed) {
    [held, heldAt] = [formatted, Date.now()];
    back = resent = false;
  }
  lead();
  showError(wrong());
  return changed;
}
/** @param {string} value */
function fill(value) {
  input.value = value;
  return check();
}
input.addEventListener("input", () => {
  if (check()) return send();
});

/** A text that was pasted: a join link opens as it is, a code in it goes; anything else stays out of the field. @param {string} text */
function take(text) {
  if (busy) return;
  const link = pastedLink(text);
  if (link) return leave(joinPath(link));
  const code = pastedCode(text, location.host);
  if (!code) return showError(TYPED_PASTE);
  fill(code);
  return send();
}

// A paste anywhere counts as one in the field.
document.addEventListener("paste", (e) => {
  if (form.hidden) return;
  e.preventDefault();
  take(e.clipboardData?.getData("text") ?? "");
});
// So does a text dropped on the field, or put in whole by a phone's keyboard, before the field's maxlength cuts it.
input.addEventListener("beforeinput", (e) => {
  const text = e.data ?? e.dataTransfer?.getData("text") ?? "";
  if (!e.cancelable || text.length <= input.maxLength) return;
  e.preventDefault();
  take(text);
});

// Paste is a rare path: what reads the clipboard loads on the first tap. Text typed while it was read wins.
paste.addEventListener("click", async () => {
  const tapped = input.value;
  const text = await import("./auth/code-rules.js").then((m) => m.clipboardText(navigator.clipboard)).catch(() => null);
  if (input.value !== tapped) return;
  if (text === null) {
    canPaste = false;
    lead();
  } else take(text);
  input.focus();
});

/** The code is on its way: it holds still, and the button says so. @param {boolean} on */
function hold(on) {
  busy = go.disabled = input.readOnly = on;
  setText(goText, on ? TYPED_CHECKING : TYPED_GO);
  lead();
}
/** @param {string} path */
function leave(path) {
  hold(true);
  location.assign(path);
  setTimeout(hold, LEAVE_MS, false);
}

/** Why the code could not be checked: said beside a field that stays as it was, since nothing is wrong with it. @param {string} title @param {string} body */
const unchecked = (title, body) =>
  import("./core/toast.js")
    .then(({ toast }) => toast(title === OFFLINE_TOAST.title ? OFFLINE_TOAST : { title, body, tone: "error" }))
    .catch(() => {});

/** The next try starts in an empty field, as Log In's. @param {import("./core/field-error.js").Words} words */
function refuse(words) {
  fill("");
  showError(words);
}

/** @returns {Promise<void>} */
async function send() {
  const code = typedValid(input.value);
  if (!code || busy) return;
  if (code === refused.code) return refuse(refused.words);
  // A join code is no pairing code: it goes to its own page unasked (CROWD-02).
  if (joinCode(code)) {
    if (navigator.onLine === false) return unchecked(OFFLINE_TOAST.title, "");
    return leave(joinPath(code));
  }
  hold(true);
  // What a try before this one said is over.
  import("./core/toast.js").then((m) => m.solved()).catch(() => {});
  if (sent.code !== code) sent = { code, key: crypto.randomUUID() };
  const headers = { "Idempotency-Key": sent.key };
  const res = await api.call("POST", "/api/claim", { body: { code }, headers, timeout: true });
  if (res.ok) {
    store.set(PID_KEY, res.value.pid);
    return leave("/a");
  }
  // Signed out: on to /a as a scanned code arrives there, which offers Log In and keeps the code.
  if (res.error === "auth_required") return leave(`/a?c=${code}`);
  hold(false);
  const why = ERRORS[res.error].phone ?? "error";
  const words = typedError(why);
  const [title = "", body = ""] = [words].flat();
  if (JUDGED.includes(why)) {
    refused = { code, words };
    refuse(words);
  } else {
    // A wait outlasts the code on the screen.
    if (why === "rate_limited") fill("");
    unchecked(title, body);
  }
  input.focus();
  if (back) return again();
}

/** A code that stands unsent goes by itself, once, when the network is back while whoever typed it is still at it. */
function again() {
  back = busy;
  if (busy || resent || Date.now() - heldAt > MINUTE_MS || !typedValid(input.value)) return;
  resent = true;
  return send();
}
addEventListener("online", again);

form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (busy) return;
  if (typedValid(input.value)) return send();
  showError(wrong() || TYPED_SHORT);
  input.focus();
});

import("./core/mark.js").then((m) => m.floatMark(byId("mascot"))).catch(() => {});
// Come back to from the page it led to, the field takes a code again, and holds none that would send itself.
addEventListener("pagehide", () => {
  input.value = "";
});
reloadOnRestore();

if (isFramed()) {
  form.hidden = true;
  setText(byId("line"), "");
  setText(byId("title"), TYPED_FRAMED);
  focusTitle(byId("title"));
} else {
  // Ready to type or paste, unless focus was already put elsewhere. A phone raises no keyboard for this.
  if (document.activeElement === document.body) input.focus({ preventScroll: true });
  // Typed before this module ran, it fired no input event this listener heard: it is read once, and goes.
  check();
  send();
}
arrange();
