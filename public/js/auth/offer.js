// The passkey offer after a code sign-in: shown only when the browser has a user-verifying authenticator, this device
// has none saved and Not Now was not chosen in the last 30 days. The email code always stays the fallback. A cancel or
// an error goes on to the next page with nothing changed.

import { COPY } from "../core/copy-auth.js";
import { createStore } from "../core/store.js";
import { byId, el, focusTitle, setText } from "../core/ui.js";
import { DAY_MS } from "../shared/units.js";
import { registerOptions, registerPasskey } from "./net.js";

const SAVED_KEY = "bloop.passkey";
const SKIP_KEY = "bloop.passkey-skip";
const SKIP_DAYS = 30;

/** localStorage when the browser allows touching it. */
function deviceStore() {
  try {
    return createStore(globalThis.localStorage);
  } catch {
    return createStore(null);
  }
}

/**
 * @param {HTMLElement} host where the offer's lines and buttons go
 * @param {() => void} go the next page
 */
export async function offerPasskey(host, go) {
  const device = deviceStore();
  const skipped = Number(device.get(SKIP_KEY));
  if (device.get(SAVED_KEY) || (skipped && Date.now() - skipped < SKIP_DAYS * DAY_MS)) return go();
  const webauthn = await import("../core/webauthn.js").catch(() => null);
  if (!webauthn || !(await webauthn.available())) return go();

  // The options are fetched as the offer shows, so the tap calls create() with no network wait before it: Safari
  // refuses a ceremony whose user activation an awaited fetch has outlived.
  const options = registerOptions();
  const save = el("button", { class: "btn primary", type: "button", "data-feature": "passkey-save" }, [COPY.offerSave]);
  const later = el("button", { class: "btn secondary", type: "button", "data-feature": "passkey-skip" }, [COPY.notNow]);
  host.replaceChildren(el("p", { class: "body" }, [COPY.offerLine]), el("div", { class: "actions" }, [save, later]));
  host.hidden = false;
  const title = byId("title");
  setText(title, COPY.offerTitle);
  focusTitle(title);
  later.addEventListener("click", () => {
    device.set(SKIP_KEY, String(Date.now()));
    go();
  });
  save.addEventListener("click", async () => {
    save.disabled = later.disabled = true;
    const got = await options;
    const credential = got.ok ? await webauthn.create(got.value.options) : null;
    if (credential && got.ok && (await registerPasskey(got.value.challengeId, credential)).ok)
      device.set(SAVED_KEY, "1");
    go();
  });
}
