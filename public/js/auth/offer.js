// The passkey offer after a code sign-in: shown only when the browser has a user-verifying authenticator, this device
// has none saved and Not Now was not chosen in the last 30 days. The email code always stays the fallback. A cancel goes on
// to the next page with nothing changed; a passkey the server did not take is said first, with where to try again.

import { CODE } from "../core/copy-code-step.js";
import { keptStore } from "../core/store.js";
import { byId, el, focusTitle, setText, within } from "../core/ui.js";
import { DAY_MS } from "../shared/units.js";
import { registerOptions, registerPasskey } from "./net.js";

const SAVED_KEY = "bloop.passkey";
const SKIP_KEY = "bloop.passkey-skip";
const SKIP_DAYS = 30;
/** The offer waits this long at most for the server's word on it. */
const OPTIONS_WAIT_MS = 2000;

/** localStorage when the browser allows touching it. */
function deviceStore() {
  try {
    return keptStore(globalThis.localStorage);
  } catch {
    return keptStore(null);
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

  // The options are fetched before the offer shows, so the tap calls create() with no network wait before it: Safari
  // refuses a ceremony whose user activation an awaited fetch has outlived.
  const options = registerOptions();
  // Someone the server lets add none (their deletion is scheduled) goes on; a slow answer or another refusal holds no offer back.
  const early = await within(options, OPTIONS_WAIT_MS);
  if (early && !early.ok && early.error === "auth_required") return go();
  const save = el("button", { class: "btn primary", type: "button", "data-feature": "passkey-save" }, [CODE.offerSave]);
  const later = el("button", { class: "btn secondary", type: "button", "data-feature": "passkey-skip" }, [CODE.notNow]);
  host.replaceChildren(el("p", { class: "body" }, [CODE.offerLine]), el("div", { class: "actions" }, [save, later]));
  host.hidden = false;
  const title = byId("title");
  setText(title, CODE.offerTitle);
  focusTitle(title);
  const failed = () => {
    const on = el("button", { class: "btn primary", type: "button", "data-feature": "passkey-continue" }, [CODE.goOn]);
    on.addEventListener("click", go);
    host.replaceChildren(el("p", { class: "body" }, [CODE.offerFailedLine]), el("div", { class: "actions" }, [on]));
    setText(title, CODE.offerFailedTitle);
    focusTitle(title);
  };
  later.addEventListener("click", () => {
    device.set(SKIP_KEY, String(Date.now()));
    go();
  });
  save.addEventListener("click", async () => {
    save.disabled = later.disabled = true;
    const got = await options;
    if (!got.ok) return failed();
    const credential = await webauthn.create(got.value.options);
    if (!credential) return go();
    if (!(await registerPasskey(got.value.challengeId, credential)).ok) return failed();
    device.set(SAVED_KEY, "1");
    go();
  });
}
