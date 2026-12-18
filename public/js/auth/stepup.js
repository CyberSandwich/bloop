// Step-up (loaded on intent): a sensitive action answered `reauth_required` shows one "Confirm It's You" toast. Its one
// action is Use Passkey (this member has one and the browser can) or Email Me a Code; on success the queued action runs
// once. Tapping the toast away, or a closed code sheet, runs nothing. Needs /css/auth.css on the page.
import { COPY } from "../core/copy-auth.js";
import { ICONS } from "../core/icons.js";
import { toast } from "../core/toast.js";
import { codeDialog } from "./code-entry.js";
import { me, reauthPasskey, reauthRequest, reauthVerify, signInOptions } from "./net.js";
import { refusalLine } from "./rules.js";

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

/**
 * The sheet that takes the emailed code. `say` shows why it could not be sent; `closed` runs when the sheet goes without a proof.
 * @param {() => void} proved @param {(line: string) => void} say @param {() => void} closed @returns {Promise<void>}
 */
async function codeSheet(proved, say, closed) {
  const sent = await reauthRequest();
  if (!sent.ok) return say(refusalLine(sent.error, COPY.down));
  let id = sent.value.challengeId;
  let done = false;
  codeDialog({
    title: COPY.stepTitle,
    submit: (digits) => reauthVerify(id, digits),
    resend: async () => {
      const again = await reauthRequest();
      if (again.ok) id = again.value.challengeId;
      return again;
    },
    done: () => {
      done = true;
      proved();
    },
  });
  // codeDialog hands back no handle; the dialog it just opened is the open one. Its own close listener ran first, so `done` is set.
  document.querySelector("dialog[open]")?.addEventListener("close", () => done || closed(), { once: true });
}

/** @returns {Promise<boolean>} */
async function prove() {
  const member = await me();
  let passkey = member.ok && member.value.passkeys > 0 && !!globalThis.PublicKeyCredential;
  // Both are ready before the tap, so create/get is the first thing the tap awaits (Safari's user activation).
  const webauthn = passkey ? import("../core/webauthn.js") : Promise.resolve(null);
  const fetched = passkey ? signInOptions("reauth") : Promise.resolve(null);
  return new Promise((resolve) => {
    // Any press on a toast takes it away, the action's too, and a full stack pushes it out: `acting` tells the action's press from
    // every other way it goes, which ends the ask.
    let acting = false;
    /** @param {string} [line] */
    const ask = (line = "") => {
      acting = false;
      toast({
        title: COPY.stepTitle,
        body: line,
        tone: line ? "error" : "info",
        icon: ICONS["shield-check"],
        ms: 0,
        action: { label: passkey ? COPY.stepPasskey : COPY.stepCode, run },
        left: () => acting || resolve(false),
      });
    };
    const run = async () => {
      acting = true;
      if (passkey) {
        if (await passkeyProof(webauthn, fetched)) return resolve(true);
        // A canceled sheet or a refusal changes nothing: the email code is the way on.
        passkey = false;
        return ask();
      }
      await codeSheet(() => resolve(true), ask, ask);
    };
    ask();
  });
}
