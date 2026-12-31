// The passkey offer after a code sign-in: shown only when the browser has a user-verifying authenticator, this device
// has none saved and Not Now was not chosen in the last 30 days. The email code always stays the fallback. A cancel goes on
// to the next page with nothing changed; a passkey the server did not take is said first, with where to try again.

import { CODE } from "../core/copy-code-step.js";
import { byId, el, focusTitle, setText, within } from "../core/ui.js";
import { DAY_MS } from "../shared/units.js";
import { ahead } from "./ahead.js";
import { registerOptions, registerPasskey } from "./net.js";
import { deviceStore, SAVED_KEY, savedHere } from "./saved.js";
import { FINGERPRINT, way } from "./way.js";

const SKIP_KEY = "bloop.passkey-skip";
const SKIP_DAYS = 30;
/** The offer waits this long at most for the server's word on it. */
const OPTIONS_WAIT_MS = 2000;

/**
 * @param {HTMLElement} host where the offer's lines and buttons go
 * @param {() => void} go the next page
 * @param {(make: () => void) => void} [move] makes a change of the card, which takes its new height with it
 */
export async function offerPasskey(host, go, move = (make) => make()) {
  const device = deviceStore();
  const skipped = Number(device.get(SKIP_KEY));
  if (device.get(SAVED_KEY) || (skipped && Date.now() - skipped < SKIP_DAYS * DAY_MS)) return go();
  const webauthn = await import("../core/webauthn.js").catch(() => null);
  if (!webauthn || !(await webauthn.available())) return go();

  // The options are fetched before the offer shows, so the tap calls create() with no network wait before it: Safari
  // refuses a ceremony whose user activation an awaited fetch has outlived.
  const options = ahead(registerOptions);
  // Someone the server lets add none (their deletion is scheduled) goes on; a slow answer or another refusal holds no offer back.
  const early = await within(options.warm(), OPTIONS_WAIT_MS);
  if (early && !early.ok && early.error === "auth_required") return go();
  const title = byId("title");
  /** @param {string} heading @param {string} text @param {HTMLElement[]} ways */
  const say = (heading, text, ways) => {
    move(() => {
      setText(title, heading);
      setText(byId("line"), text);
      host.replaceChildren(el("div", { class: "code-step" }, [el("div", { class: "ways" }, ways)]));
      host.hidden = false;
    });
    focusTitle(title);
  };
  const save = way(CODE.offerSave, FINGERPRINT, "passkey-save", true);
  const later = way(CODE.notNow, null, "passkey-skip");
  say(CODE.offerTitle, CODE.offerLine, [save, later]);
  const failed = () => {
    const on = way(CODE.goOn, null, "passkey-continue", true);
    on.addEventListener("click", go);
    say(CODE.offerFailedTitle, CODE.offerFailedLine, [on]);
  };
  later.addEventListener("click", () => {
    device.set(SKIP_KEY, String(Date.now()));
    go();
  });
  save.addEventListener("click", async () => {
    save.disabled = later.disabled = true;
    const got = await options.take();
    if (!got.ok) return failed();
    const credential = await webauthn.create(got.value.options);
    if (!credential) return go();
    if (!(await registerPasskey(got.value.challengeId, credential)).ok) return failed();
    savedHere();
    go();
  });
}
