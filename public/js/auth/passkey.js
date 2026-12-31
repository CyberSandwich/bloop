// Log In's passkey. Its options are asked for ahead of the tap, so the sheet opens with no network wait before it (Safari
// refuses a ceremony whose user activation an awaited fetch has outlived). A canceled sheet changes nothing.
import { SIGNIN } from "../core/copy-signin.js";
import { ahead } from "./ahead.js";
import { signInOptions, signInPasskey } from "./net.js";
import { landing } from "./rules.js";
import { refused, tell } from "./said.js";
import { savedHere } from "./saved.js";

const options = ahead(() => signInOptions());
const webauthn = () => import("../core/webauthn.js");
/** The first sign that someone will log in: its module and its options, never at first paint. */
export function warm() {
  webauthn().catch(() => {});
  options.warm();
}

// One ceremony at a time: each options call replaces the binder cookie, so a second tap voids the first sheet's challenge.
let signingIn = false;
/** @param {string | null} next the page asked for */
export async function logIn(next) {
  if (signingIn) return;
  if (!navigator.cookieEnabled) return void tell(SIGNIN.noCookies);
  signingIn = true;
  try {
    const [{ get }, got] = await Promise.all([webauthn(), options.take()]);
    const credential = got.ok ? await get(got.value.options) : null;
    if (!got.ok) return refused(got);
    // Canceled: the next tap finds its options waiting, as the first did.
    if (!credential) return void options.warm();
    const res = await signInPasskey(got.value.challengeId, credential, next);
    if (res.ok) {
      savedHere(credential);
      return location.assign(landing(res.value.next));
    }
    options.warm();
    tell(SIGNIN.passkeyFailed);
  } finally {
    signingIn = false;
  }
}
