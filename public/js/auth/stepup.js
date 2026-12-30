// Step-up (loaded on intent): a sensitive action answered `reauth_required` shows one "Confirm It's You" toast. Its one
// action is Use Passkey (this member has one and the browser can) or Email Me a Code; on success the queued action runs
// once. Tapping the toast away, or a closed code sheet, runs nothing. Needs /css/auth.css on the page.
import { COPY } from "../core/copy-auth.js";
import { CODE } from "../core/copy-code-step.js";
import { ICONS } from "../core/icons.js";
import { toast } from "../core/toast.js";
import { codeDialog } from "./code-entry.js";
import { me, reauthPasskey, reauthRequest, reauthVerify, signInOptions } from "./net.js";
import { OPTIONS_FRESH_MS, refusalLine } from "./rules.js";

/** @type {Promise<boolean> | null} */
let proving = null;

/** Whether the member proved it, shown once however many actions ask at once. @returns {Promise<boolean>} */
export const proveFresh = () => {
  proving ??= prove().finally(() => {
    proving = null;
  });
  return proving;
};

/**
 * The server's answer; not ok and no error where the sheet was canceled or can't be shown.
 * @param {Promise<any>} webauthn @param {Promise<any> | null} fetched its options
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function passkeyProof(webauthn, fetched) {
  const [module, options] = await Promise.all([webauthn, fetched]);
  if (!options.ok) return options;
  const credential = module && (await module.get(options.value.options));
  return credential ? reauthPasskey(options.value.challengeId, credential) : { ok: false };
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
  const dialog = codeDialog({
    title: CODE.stepTitle,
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
  // Its own close listener runs first, so `done` is set.
  dialog.addEventListener("close", () => done || closed(), { once: true });
}

/** @returns {Promise<boolean>} */
async function prove() {
  const member = await me();
  let passkey = member.ok && (member.value.passkeys ?? 0) > 0 && !!globalThis.PublicKeyCredential;
  // Both are ready before the tap, so create/get is the first thing the tap awaits (Safari's user activation).
  const webauthn = passkey ? import("../core/webauthn.js").catch(() => null) : Promise.resolve(null);
  const [fetched, fetchedAt] = [passkey ? signInOptions("reauth") : null, Date.now()];
  return new Promise((resolve) => {
    // Any press on a toast takes it away, the action's too, and a full stack pushes it out: `acting` tells the action's press from
    // every other way it goes, which ends the ask.
    let acting = false;
    /** @param {string} [line] */
    const ask = (line = "") => {
      acting = false;
      toast({
        title: CODE.stepTitle,
        body: line,
        tone: line ? "error" : "info",
        icon: ICONS["shield-check"],
        ms: 0,
        action: { label: passkey ? CODE.stepPasskey : CODE.stepCode, run },
        left: () => acting || resolve(false),
      });
    };
    const run = async () => {
      acting = true;
      if (passkey) {
        // The question can stand for long: options the server would refuse by now are asked for again.
        const old = Date.now() - fetchedAt > OPTIONS_FRESH_MS;
        const proof = await passkeyProof(webauthn, old ? signInOptions("reauth") : fetched);
        if (proof.ok) return resolve(true);
        // The email code is the way on. A refusal says why, a canceled sheet says nothing.
        passkey = false;
        return ask(proof.error ? refusalLine(proof.error, CODE.stepRefused) : "");
      }
      await codeSheet(() => resolve(true), ask, ask);
    };
    ask();
  });
}
