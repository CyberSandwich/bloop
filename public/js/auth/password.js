// A password as one more way in on /signin, and the authenticator app's code after it. Only where the server's config names
// it (login.js loads this then); no server does yet, so it is seen on the gallery's made-up answers alone.
import { COPY } from "../core/copy-auth.js";
import { SIGNIN } from "../core/copy-signin.js";
import { ICONS } from "../core/icons.js";
import { ariaFlag, byId, el } from "../core/ui.js";
import { normalizeEmail } from "../shared/email.js";
import { change, loadCard } from "../signin.js";
import { signInPassword, verifySecond } from "./net.js";
import { isTransport, landing } from "./rules.js";
import { refused, tell } from "./said.js";
import { showCode } from "./step.js";
import { way } from "./way.js";

/** Lucide's key-round. @type {import("../types.js").IconPart[]} */
const KEY = [
  "M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z",
  ["circle", { cx: "16.5", cy: "7.5", r: ".5", fill: "currentColor" }],
];

/**
 * @param {object} o
 * @param {string | null} o.next
 * @param {(words: import("../core/copy-signin.js").Words) => void} o.warn about the address
 * @param {() => Promise<void>} o.mail mails a code to the address
 */
export async function showPassword({ next, warn, mail }) {
  await loadCard();
  const email = /** @type {HTMLInputElement} */ (byId("email"));
  const passkey = byId("passkey");
  const field = /** @type {HTMLInputElement} */ (
    el("input", {
      class: "field",
      id: "password",
      type: "password",
      autocomplete: "current-password",
      placeholder: SIGNIN.password,
      "aria-label": SIGNIN.password,
    })
  );
  const button = way(SIGNIN.usePassword, KEY, "signin-password");
  button.id = "password-go";
  const typed = () => {
    const address = email.value.trim();
    return { address, good: Boolean(address && normalizeEmail(address)) };
  };

  const [wrong, wrongLine] = SIGNIN.passwordWrong;
  /** The toast stays until something is typed, or another way in is taken. */
  const settle = async () => {
    ariaFlag(field, "aria-invalid", false);
    (await import("../core/toast.js")).solved(wrong);
  };
  // Only a refused password offers the way round it: a mailed code logs in too.
  const refuse = async () => {
    const { toast } = await import("../core/toast.js");
    const run = async () => {
      settle();
      await mail();
      if (!field.offsetWidth) field.value = "";
    };
    toast({ title: wrong, body: wrongLine, tone: "error", action: { label: SIGNIN.passwordLost, run } });
    // Where the toast is its button alone (core/toast-place.js), the field says what was wrong.
    ariaFlag(field, "aria-invalid", true);
    field.select();
  };
  for (const it of [email, field]) it.addEventListener("input", settle);

  /** The one that leads is dark and stands over the other; the password's field is there while it leads. @param {boolean} open */
  const lead = (open) => {
    if (open) {
      email.after(field);
      passkey.before(button);
    } else {
      field.value = "";
      field.remove();
      passkey.after(button);
    }
    for (const [it, dark] of /** @type {const} */ ([
      [button, open],
      [passkey, !open],
    ])) {
      it.classList.toggle("primary", dark);
      it.classList.toggle("secondary", !dark);
    }
    /** @type {HTMLElement} */ (button.querySelector(".face")?.lastElementChild).textContent = open
      ? COPY.signInTitle
      : SIGNIN.usePassword;
    button.removeAttribute("aria-label");
  };
  passkey.addEventListener("click", () => {
    if (!field.isConnected) return;
    settle();
    change(() => lead(false));
  });

  async function send() {
    const { address, good } = typed();
    if (!good) {
      email.focus();
      return warn(address ? SIGNIN.warnBad : SIGNIN.warnEmpty);
    }
    if (!field.value) {
      field.focus();
      return tell(SIGNIN.passwordEmpty);
    }
    button.disabled = true;
    const res = await signInPassword(address, field.value, next);
    button.disabled = false;
    if (!res.ok) return void (isTransport(res.error ?? "") ? refused(res) : refuse());
    settle();
    field.value = "";
    if (!res.value.second) return location.assign(landing(res.value.next));
    showCode({
      submit: verifySecond,
      heading: SIGNIN.secondTitle,
      line: SIGNIN.secondLine,
      label: SIGNIN.secondLabel,
      mark: ICONS["shield-check"],
      terms: false,
    });
  }
  button.addEventListener("click", () => {
    if (field.isConnected) return void send();
    change(() => lead(true));
    const { address, good } = typed();
    (good ? field : email).focus();
    if (address && !good) warn(SIGNIN.warnBad);
  });
  // Enter would send the form, which mails a code.
  for (const it of [email, field])
    it.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || !button.offsetWidth) return;
      e.preventDefault();
      button.click();
    });
  // Where there is no passkey the password leads, open from the start.
  change(() => lead(!globalThis.PublicKeyCredential));
}
