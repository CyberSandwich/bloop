// Step-up (loaded on intent): a sensitive action answered `reauth_required` shows one "Confirm It's You" pill. Its one
// action is Use Passkey (this member has one and the browser can) or Email Me a Code; on success the queued action runs
// once. Closing the pill, or a canceled passkey sheet, runs nothing. Needs /css/auth.css on the page.
import { codeStep } from "../auth/code-entry.js";
import { me, reauthPasskey, reauthRequest, reauthVerify, signInOptions } from "../auth/net.js";
import { refusalLine } from "../auth/rules.js";
import { COPY } from "./copy-auth.js";
import { styled } from "./lazy.js";
import { CLOSE, pill } from "./pill.js";
import { el, icon, setText } from "./ui.js";

/** @type {Promise<boolean> | null} */
let proving = null;

/** Whether the member proved it, shown once however many actions ask at once. @returns {Promise<boolean>} */
export const proveFresh = () => {
  proving ??= prove().finally(() => {
    proving = null;
  });
  return proving;
};

/** @param {Promise<any>} webauthn @param {Promise<any>} fetched options asked for before the tap */
async function passkeyProof(webauthn, fetched) {
  const [{ get }, options] = await Promise.all([webauthn, fetched]);
  const credential = options.ok ? await get(options.value.options) : null;
  return credential !== null && (await reauthPasskey(options.value.challengeId, credential)).ok;
}

/** The sheet that takes the emailed code. @param {() => void} proved @param {(line: string) => void} say @returns {Promise<void>} */
async function codeSheet(proved, say) {
  const sent = await reauthRequest();
  if (!sent.ok) return say(refusalLine(sent.error, COPY.down));
  let id = sent.value.challengeId;
  const cancel = el("button", { class: "btn secondary", type: "button", "data-feature": "stepup-cancel" }, [
    COPY.cancel,
  ]);
  const dialog = el("dialog", { class: "leave glass glass-pane" }, []);
  const code = codeStep({
    submit: (digits) => reauthVerify(id, digits),
    resend: async () => {
      const again = await reauthRequest();
      if (again.ok) id = again.value.challengeId;
      return again;
    },
    done: () => {
      dialog.remove();
      proved();
    },
  });
  dialog.append(el("h2", {}, [COPY.stepTitle]), code.node, cancel);
  cancel.addEventListener("click", () => dialog.remove());
  dialog.addEventListener("cancel", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  code.focus();
}

/** @returns {Promise<boolean>} */
async function prove() {
  const [member] = await Promise.all([me(), styled("/css/upload.css")]);
  let passkey = member.ok && member.value.passkeys > 0 && !!globalThis.PublicKeyCredential;
  // Both are ready before the tap, so create/get is the first thing the tap awaits (Safari's user activation).
  const webauthn = passkey ? import("./webauthn.js") : Promise.resolve(null);
  const fetched = passkey ? signInOptions("reauth") : Promise.resolve(null);
  return new Promise((resolve) => {
    const act = el("button", { class: "btn primary", type: "button", "data-feature": "stepup-act" }, []);
    const close = el(
      "button",
      { class: "up-close", type: "button", "aria-label": COPY.close, "data-feature": "stepup-close" },
      [icon(CLOSE)],
    );
    const face = pill({ title: COPY.stepTitle, line: COPY.stepLine, wrap: true, slot: [act, close] });
    const end = (/** @type {boolean} */ proved) => {
      face.leave();
      resolve(proved);
    };
    const label = () => setText(act, passkey ? COPY.stepPasskey : COPY.stepCode);
    label();
    close.addEventListener("click", () => end(false));
    act.addEventListener("click", async () => {
      act.disabled = true;
      if (passkey) {
        if (await passkeyProof(webauthn, fetched)) return end(true);
        // A canceled sheet or a refusal changes nothing: the email code is the way on.
        passkey = false;
        label();
      } else
        await codeSheet(
          () => end(true),
          (line) => face.update({ line }),
        );
      act.disabled = false;
    });
  });
}
