// Sign in (/signin): an email, a code, then the passkey offer. The code request answers the same for any address.

import { captcha } from "./auth/captcha.js";
import { codeStep } from "./auth/code-entry.js";
import { COPY } from "./auth/copy.js";
import { requestCode, revertEmail, signInOptions, signInPasskey, verifyCode } from "./auth/net.js";
import { offerPasskey } from "./auth/offer.js";
import { landing } from "./auth/rules.js";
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
const challenge = captcha(byId("captcha"), "signin");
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

/** The sentence for a refused request: the network, the address, the rate limit, or the service. @param {string} error */
const refusal = (error) =>
  error === "email_invalid"
    ? COPY.emailInvalid
    : error === "offline"
      ? COPY.offline
      : error === "rate_limited"
        ? COPY.limited
        : error === "service_down"
          ? COPY.down
          : COPY.blocked;

/** Asks for a code to the typed address. Null on success, else the line to show. @returns {Promise<string | null>} */
async function request() {
  const token = await challenge.token();
  if (!token) return COPY.blocked;
  const res = await requestCode(email.value.trim(), token);
  if (!res.ok) return refusal(res.error);
  challengeId = res.value.challengeId;
  return null;
}

function showCode() {
  form.hidden = true;
  step.hidden = false;
  say("Check Your Email", COPY.sent);
  const code = codeStep({
    submit: (digits) => verifyCode(challengeId, digits, next),
    resend: async () => (await request()) === null,
    done: (res) => {
      code.node.hidden = true;
      offerPasskey(step, () => location.assign(landing(res.value.next)));
    },
  });
  step.replaceChildren(code.node);
  code.focus();
}

email.addEventListener("input", () => {
  check();
  showError("");
});
// Turnstile and the passkey module load on the first intent, never at first paint.
email.addEventListener(
  "focus",
  () => {
    challenge.warm();
    import("./core/webauthn.js").catch(() => {});
  },
  { once: true },
);
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (go.disabled) return;
  busy = true;
  go.disabled = true;
  setText(go, COPY.checking);
  const failed = await request();
  busy = false;
  setText(go, failed === COPY.blocked ? COPY.tryAgain : "Continue");
  check();
  if (failed === null) return showCode();
  showError(failed);
});

// Passkey: the sheet is requested inside the tap. A canceled sheet changes nothing.
passkey.hidden = !globalThis.PublicKeyCredential;
passkey.addEventListener("click", async () => {
  const webauthn = await import("./core/webauthn.js");
  const options = await signInOptions();
  const credential = options.ok ? await webauthn.get(options.value.options) : null;
  if (!credential) return showError(options.ok ? "" : refusal(options.error));
  const res = await signInPasskey(credential);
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
    setText(title, "Sign In");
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
