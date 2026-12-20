// The steps of /signin that need the network, loaded after first paint or with the first tap (signin.js): the code request,
// the code, the passkey, and the way back from a provider or from the mail that says the email changed. The code request
// answers the same for any address. A warning is a toast and the field's own flag; the page stays as it is.
import { COPY } from "../core/copy-auth.js";
import { SIGNIN } from "../core/copy-signin.js";
import { ariaFlag, byId, el, focusTitle, setText } from "../core/ui.js";
import { normalizeEmail } from "../shared/email.js";
import { MINUTE_MS } from "../shared/units.js";
import { loadCard, show, soldOut } from "../signin.js";
import {
  authConfig,
  lazyTurnstile,
  requestCode,
  revertEmail,
  signInOptions,
  signInPasskey,
  verifyCode,
  verifyOidc,
} from "./net.js";
import { landing } from "./rules.js";

/** @typedef {import("../core/copy-signin.js").Words} Words */
const form = byId("email-form");
const email = /** @type {HTMLInputElement} */ (byId("email"));
const hint = byId("email-error");
const go = /** @type {HTMLButtonElement} */ (byId("go"));
const passkey = byId("passkey");
const step = byId("step");
const title = byId("title");
const line = byId("line");
const next = new URLSearchParams(location.search).get("next");
const challenge = lazyTurnstile(byId("captcha"), "signin");
const goWords = go.textContent ?? "";
let challengeId = "";
let busy = false;

/** Whether the server takes new members (the config's `signup`); a config that did not come reads as no. */
export const signupIsOpen = () => authConfig().then((res) => res.ok && res.value.signup === "open");

/** A warning toast: the page stays as it is. @param {Words} words */
const tell = ([heading, text]) =>
  import("../core/toast.js").then(({ toast }) => toast({ title: heading, body: text, tone: "warning" }));
/** A warning about the address: the toast, and the field's own flag with the words as its description; the next edit clears both. @param {Words} words */
function warn(words) {
  setText(hint, words.join(". "));
  ariaFlag(email, "aria-invalid", true);
  tell(words);
}
/** A refused request that is not about the typed address: the toast account and admin use. @param {{error?: string}} res */
const refused = async (res) => (await import("./notify.js")).failed(res, COPY.failBlocked);
email.addEventListener("input", () => {
  setText(hint, "");
  ariaFlag(email, "aria-invalid", false);
});

/** @param {string} heading @param {string} text */
function say(heading, text) {
  setText(title, heading);
  setText(line, text);
  focusTitle(title);
}

/** Asks for a code to the typed address; a widget that could not run reads as the network blocking it. */
async function request() {
  const token = await challenge.token();
  if (!token) return { ok: false, error: "network_blocked" };
  const res = await requestCode(email.value.trim(), token);
  if (res.ok) challengeId = res.value.challengeId;
  return res;
}

/** @param {{submit: (digits: string) => Promise<any>, resend: () => Promise<any>, line: string}} how */
async function showCode({ submit, resend, line: sentLine }) {
  form.hidden = true;
  step.hidden = false;
  say(COPY.codeTitle, sentLine);
  const [{ codeStep }, { offerPasskey }] = await Promise.all([import("./code-entry.js"), import("./offer.js")]);
  const code = codeStep({
    submit: async (digits) => {
      const res = await submit(digits);
      // The places went while the code was on its way: back on Sign Up, which now says so.
      if (!res.ok && res.error === "signup_full") {
        tell(SIGNIN.signupFull);
        step.hidden = true;
        form.hidden = false;
        setText(line, "");
        soldOut();
        focusTitle(title);
      }
      return res;
    },
    resend,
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
let optionsAt = 0;
// Under the server's challenge lifetime (CHALLENGE_TTL_MS, 5 min, src/worker/auth/webauthn.ts): an older prefetch is refused.
const OPTIONS_FRESH_MS = 4 * MINUTE_MS;
const webauthn = () => import("../core/webauthn.js");
/** The first focus of the email field: Turnstile and the passkey module load on the first intent, never at first paint. */
export function warm() {
  challenge.warm();
  if (!passkey.hidden) {
    webauthn().catch(() => {});
    options ??= signInOptions();
    optionsAt = Date.now();
  }
}

/** A button's words change as one goes out and the other comes in, once card.js is in. @param {typeof import("./card.js") | null} card @param {HTMLElement} btn @param {string} text */
function label(card, btn, text) {
  btn.removeAttribute("aria-label");
  if (card) card.swap(btn, text);
  else setText(/** @type {HTMLElement} */ (btn.querySelector(".face")?.lastElementChild), text);
}

/** The email form's send: a code to the typed address, then the code step. */
export async function submit() {
  if (busy) return;
  if (!navigator.cookieEnabled) return void tell(SIGNIN.noCookies);
  const typed = email.value.trim();
  if (!typed || !normalizeEmail(typed)) return warn(typed ? SIGNIN.warnBad : SIGNIN.warnEmpty);
  busy = go.disabled = true;
  const card = await loadCard();
  label(card, go, COPY.checking);
  const res = await request();
  busy = go.disabled = false;
  label(card, go, !res.ok && res.error === "network_blocked" ? COPY.tryAgain : goWords);
  if (res.ok) {
    return showCode({
      submit: (digits) => verifyCode(challengeId, digits, next),
      resend: request,
      line: COPY.sent,
    });
  }
  if (res.error === "email_invalid") return warn(SIGNIN.warnBad);
  refused(res);
}

// Passkey: the sheet is requested inside the tap. A canceled sheet changes nothing.
// One ceremony at a time: each options call replaces the binder cookie, so a second tap voids the first sheet's challenge.
let signingIn = false;
export async function tap() {
  if (signingIn) return;
  if (!navigator.cookieEnabled) return void tell(SIGNIN.noCookies);
  signingIn = true;
  try {
    const asked = options && Date.now() - optionsAt < OPTIONS_FRESH_MS ? options : signInOptions();
    options = null;
    const [{ get }, got] = await Promise.all([webauthn(), asked]);
    const credential = got.ok ? await get(got.value.options) : null;
    if (!got.ok) return refused(got);
    if (!credential) return;
    const res = await signInPasskey(got.value.challengeId, credential, next);
    if (res.ok) return location.assign(landing(res.value.next));
    tell(SIGNIN.passkeyFailed);
  } finally {
    signingIn = false;
  }
}

/** A revert link's page: ask first, then clear the change from the address. @param {string} token */
function askRevert(token) {
  form.hidden = true;
  step.hidden = false;
  say(SIGNIN.revertTitle, SIGNIN.revertLine);
  const change = el("button", { class: "btn primary", type: "button", "data-feature": "email-revert" }, [
    SIGNIN.revertGo,
  ]);
  const keep = el("button", { class: "btn secondary", type: "button", "data-feature": "email-revert-skip" }, [
    COPY.notNow,
  ]);
  step.replaceChildren(el("div", { class: "actions" }, [change, keep]));
  const back = () => {
    step.hidden = true;
    form.hidden = false;
    show("in");
  };
  keep.addEventListener("click", () => {
    setText(line, "");
    back();
  });
  change.addEventListener("click", async () => {
    change.disabled = true;
    const res = await revertEmail(token);
    setText(line, res.ok ? SIGNIN.revertDone : res.error === "offline" ? COPY.offline : SIGNIN.revertDead);
    if (res.ok || res.error !== "offline") back();
    else change.disabled = false;
  });
}

/** The page was opened by a link that carries a hash (read once, cleared here): a provider's way back, or a mail's revert. @param {string} hash */
export function arrive(hash) {
  history.replaceState(null, "", location.pathname + location.search);
  const provider = /^#oidc=(google|microsoft)$/.exec(hash)?.[1];
  const token = /^#revert=(.+)$/.exec(hash)?.[1];
  if (token) askRevert(token);
  if (provider)
    showCode({
      submit: verifyOidc,
      // A new code is a new sign-in with the same provider.
      resend: () =>
        new Promise(() => location.assign(`/auth/${provider}/start${next ? `?next=${encodeURIComponent(next)}` : ""}`)),
      line: SIGNIN.oidcSent,
    });
}
