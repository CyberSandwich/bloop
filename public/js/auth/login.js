// Log In and Sign Up by address: the code request, loaded with the first tap or after first paint (signin.js), and the other
// ways in the server's config names. The request answers the same for any address. A warning is a toast and the field's own
// flag; the page stays as it is.
import { COPY } from "../core/copy-auth.js";
import { SIGNIN } from "../core/copy-signin.js";
import { ariaFlag, byId, setText } from "../core/ui.js";
import { dropOwn } from "../join/old-seat.js";
import { normalizeEmail } from "../shared/email.js";
import { arrange, loadCard } from "../signin.js";
import { authConfig, lazyTurnstile, requestCode, verifyCode } from "./net.js";
import { logIn, warm as warmPasskey } from "./passkey.js";
import { mailed } from "./rules.js";
import { refused, sentLine, tell } from "./said.js";
import { showCode, stepParts } from "./step.js";

const email = /** @type {HTMLInputElement} */ (byId("email"));
const hint = byId("email-error");
const go = /** @type {HTMLButtonElement} */ (byId("go"));
const passkey = byId("passkey");
export const next = new URLSearchParams(location.search).get("next");
const challenge = lazyTurnstile(byId("captcha"), "signin");
const goWords = go.querySelector(".face")?.textContent ?? "";
let busy = false;

// Every log-out ends on this page, and so does a log-in that ran out.
dropOwn();

/** Whether the server takes new members (the config's `signup`); null where the config did not come. */
export const signupState = () => authConfig().then((res) => (res.ok ? res.value.signup : null));

// The other ways in, each loaded only where the config names it; a config that did not come shows none.
authConfig().then(async (res) => {
  if (!res.ok) return;
  const set = Object.entries(res.value.providers ?? {}).flatMap(([name, on]) => (on ? [name] : []));
  if (set.length > 0) (await import("./providers.js")).showProviders(set, next);
  // No server names it yet.
  if (/** @type {{password?: boolean}} */ (res.value).password)
    (await import("./password.js")).showPassword({ next, warn, mail: () => submit("in") });
});

/** A warning about the address: the toast, and the field's own flag with the words as its description; the next edit clears both. @param {import("../core/copy-signin.js").Words} words */
function warn(words) {
  flag(words);
  tell(words);
}
/** @param {readonly string[]} words none clears it */
function flag(words) {
  setText(hint, words.join(". "));
  ariaFlag(email, "aria-invalid", words.length > 0);
}
email.addEventListener("input", () => flag([]));
// Left with an address that cannot be one: the flag alone, the toast waits for a press.
email.addEventListener("change", () => {
  const typed = email.value.trim();
  if (typed && !normalizeEmail(typed)) flag(SIGNIN.warnBad);
});

/**
 * Asks for a code to the address; a widget that could not run reads as the network blocking it.
 * @param {string} address @returns {Promise<{ok: boolean, value?: any, error?: string}>}
 */
async function request(address) {
  const token = await challenge.token();
  if (!token) return { ok: false, error: "network_blocked" };
  return requestCode(address, token);
}

/** The first focus of the email field: Turnstile and the passkey module load on the first intent, never at first paint. */
export function warm() {
  challenge.warm();
  if (!passkey.hidden) warmPasskey();
}
/** The passkey button's press. */
export const tap = () => logIn(next);

/**
 * The email form's send: a code to the typed address, then the code step.
 * @param {"in" | "up"} from the side it was pressed on; the switch may turn while the code is on its way
 */
export async function submit(from) {
  if (busy) return;
  if (!navigator.cookieEnabled) return void tell(SIGNIN.noCookies);
  const typed = email.value.trim();
  if (!typed || !normalizeEmail(typed)) return warn(typed ? SIGNIN.warnBad : SIGNIN.warnEmpty);
  busy = go.disabled = true;
  const card = await loadCard();
  // The button's words change as one goes out and the other comes in, once card.js is in.
  const label = (/** @type {string} */ text) => {
    if (card) card.swap(go, text);
    else setText(/** @type {HTMLElement} */ (go.querySelector(".face")?.lastElementChild), text);
    arrange();
  };
  label(COPY.checking);
  const parts = stepParts();
  const res = await request(typed);
  // Until the step can show, a second press would mail a second code.
  if (res.ok) await parts;
  busy = go.disabled = false;
  label(!res.ok && res.error === "network_blocked" ? COPY.tryAgain : goWords);
  if (!res.ok) return res.error === "email_invalid" ? warn(SIGNIN.warnBad) : refused(res);
  // This step's own: a New Code still on its way after Back must not reach the next one.
  const code = mailed(
    res.value.challengeId,
    () => request(typed),
    (id, digits) => verifyCode(id, digits, next),
  );
  return showCode({
    submit: code.submit,
    resend: async () => {
      const again = await code.resend();
      return again.ok ? { ...again, line: sentLine(again.value.codes, typed, SIGNIN.sent(typed)) } : again;
    },
    line: sentLine(res.value.codes, typed, SIGNIN.sent(typed)),
    terms: from === "in",
  });
}
