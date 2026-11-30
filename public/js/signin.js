// Sign in (/signin): an email, a code, then the passkey offer. The code request answers the same for any address.

import { lazyTurnstile, requestCode, revertEmail, signInOptions, signInPasskey, verifyCode } from "./auth/net.js";
import { landing, refusalLine } from "./auth/rules.js";
import { COPY } from "./core/copy-auth.js";
import { ariaFlag, byId, el, focusTitle, setText } from "./core/ui.js";

const form = byId("email-form");
const email = /** @type {HTMLInputElement} */ (byId("email"));
const go = /** @type {HTMLButtonElement} */ (byId("go"));
const passkey = byId("passkey");
const errorLine = byId("email-error");
const step = byId("step");
const title = byId("title");
const line = byId("line");
const next = new URLSearchParams(location.search).get("next");
const challenge = lazyTurnstile(byId("captcha"), "signin");
let challengeId = "";
let busy = false;
const cookiesOff = !navigator.cookieEnabled;

/** @param {string} text */
function showError(text) {
  setText(byId("email-error-text"), text);
  errorLine.classList.toggle("is-on", text !== "");
  ariaFlag(email, "aria-invalid", text !== "");
}
/** @param {string} heading @param {string} text */
function say(heading, text) {
  setText(title, heading);
  setText(line, text);
  focusTitle(title);
}
function check() {
  go.disabled = busy || cookiesOff || email.value === "" || !email.validity.valid;
}

/** Asks for a code to the typed address; a widget that could not run reads as the network blocking it. */
async function request() {
  const token = await challenge.token();
  if (!token) return { ok: false, error: "network_blocked" };
  const res = await requestCode(email.value.trim(), token);
  if (res.ok) challengeId = res.value.challengeId;
  return res;
}

async function showCode() {
  form.hidden = true;
  step.hidden = false;
  say(COPY.codeTitle, COPY.sent);
  const [{ codeStep }, { offerPasskey }] = await Promise.all([
    import("./auth/code-entry.js"),
    import("./auth/offer.js"),
  ]);
  const code = codeStep({
    submit: (digits) => verifyCode(challengeId, digits, next),
    resend: request,
    done: (res) => {
      code.node.hidden = true;
      offerPasskey(step, () => location.assign(landing(res.value.next)));
    },
  });
  step.replaceChildren(code.node);
  code.focus();
}

// The passkey options are asked for ahead of the tap, so the sheet opens with no network wait before it (Safari
// refuses a ceremony whose user activation an awaited fetch has outlived).
/** @type {ReturnType<typeof signInOptions> | null} */
let options = null;
const webauthn = () => import("./core/webauthn.js");
email.addEventListener("input", () => {
  check();
  showError("");
});
// Turnstile and the passkey module load on the first intent, never at first paint.
email.addEventListener(
  "focus",
  () => {
    challenge.warm();
    if (!passkey.hidden) {
      webauthn().catch(() => {});
      options ??= signInOptions();
    }
  },
  { once: true },
);
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (go.disabled) return;
  busy = true;
  go.disabled = true;
  setText(go, COPY.checking);
  const res = await request();
  busy = false;
  setText(go, !res.ok && res.error === "network_blocked" ? COPY.tryAgain : COPY.cont);
  check();
  if (res.ok) return showCode();
  showError(refusalLine(res.error ?? ""));
});

// Passkey: the sheet is requested inside the tap. A canceled sheet changes nothing.
passkey.hidden = !globalThis.PublicKeyCredential;
passkey.addEventListener("click", async () => {
  const asked = options ?? signInOptions();
  options = null;
  const [{ get }, got] = await Promise.all([webauthn(), asked]);
  const credential = got.ok ? await get(got.value.options) : null;
  if (!got.ok) return showError(refusalLine(got.error));
  if (!credential) return;
  const res = await signInPasskey(got.value.challengeId, credential, next);
  if (res.ok) return location.assign(landing(res.value.next));
  showError(COPY.passkeyFailed);
});

// A revert link (#revert=<token>) from the mail that says the email changed: ask first, then clear it from the address.
const reverting = /^#revert=(.+)$/.exec(location.hash)?.[1];
if (reverting) {
  history.replaceState(null, "", location.pathname + location.search);
  form.hidden = true;
  step.hidden = false;
  say(COPY.revertTitle, COPY.revertLine);
  const change = el("button", { class: "btn primary", type: "button", "data-feature": "email-revert" }, [
    COPY.revertGo,
  ]);
  const keep = el("button", { class: "btn secondary", type: "button", "data-feature": "email-revert-skip" }, [
    COPY.notNow,
  ]);
  step.replaceChildren(el("div", { class: "actions" }, [change, keep]));
  const back = () => {
    step.hidden = true;
    form.hidden = false;
    setText(title, COPY.signInTitle);
  };
  keep.addEventListener("click", () => {
    setText(line, "");
    back();
  });
  change.addEventListener("click", async () => {
    change.disabled = true;
    const res = await revertEmail(reverting);
    setText(line, res.ok ? COPY.revertDone : res.error === "offline" ? COPY.offline : COPY.revertDead);
    if (res.ok || res.error !== "offline") back();
    else change.disabled = false;
  });
}

if (cookiesOff) showError(COPY.noCookies);
check();
