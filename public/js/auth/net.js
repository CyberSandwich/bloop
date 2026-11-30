// The auth routes the pages call, with their shapes (src/shared/protocol/account.ts): one file, so a change of the
// server's contract is one edit here.
import { createApi } from "../core/api.js";

export const api = createApi();

/**
 * Runs a write; one answered `reauth_required` asks for a fresh proof (the step-up module loads only then) and runs
 * once more. A canceled proof returns the first answer, and nothing ran.
 * @template {{ok: boolean, error?: string}} R
 * @param {() => Promise<R>} call
 * @returns {Promise<R>}
 */
export async function withStepUp(call) {
  const first = await call();
  if (first.ok || first.error !== "reauth_required") return first;
  const { proveFresh } = await import("../core/stepup.js");
  return (await proveFresh()) ? call() : first;
}

export const me = () => api.get("/api/me");
export const signOut = () => api.post("/api/me/signout", {});
/**
 * The widget of core/turnstile.js, loaded on the first intent (a field's focus, a tap), never at first paint.
 * @param {HTMLElement} host @param {string} action
 */
export function lazyTurnstile(host, action) {
  /** @type {Promise<{token: () => Promise<string | null>}> | undefined} */
  let widget;
  const load = () =>
    (widget ??= import("../core/turnstile.js").then((m) => {
      const made = m.turnstile(host, action);
      made.warm();
      return made;
    }));
  return {
    warm: () => void load().catch(() => {}),
    /** A fresh token, or null when no widget could run. @returns {Promise<string | null>} */
    async token() {
      try {
        return await (await load()).token();
      } catch {
        widget = undefined;
        return null;
      }
    },
  };
}
/** @param {string} email @param {string} turnstile */
export const requestCode = (email, turnstile) => api.post("/api/auth/code/request", { email, turnstile });
/** @param {string} challengeId @param {string} code @param {string | null} next */
export const verifyCode = (challengeId, code, next) =>
  api.post("/api/auth/code/verify", { challengeId, code, ...(next ? { next } : {}) });
/** @param {string} token */
export const peekInvite = (token) => api.post("/api/invite/peek", { token });
/** @param {string} token @param {string} turnstile */
export const acceptInvite = (token, turnstile) => api.post("/api/invite/accept", { token, turnstile });
/** @param {string} challengeId @param {string} code */
export const verifyInvite = (challengeId, code) => api.post("/api/invite/verify", { challengeId, code });
export const signInOptions = () => api.post("/api/auth/passkey/options", {});
/** @param {unknown} credential */
export const signInPasskey = (credential) => api.post("/api/auth/passkey/verify", { credential });
export const registerOptions = () => api.post("/api/me/passkeys/options", {});
/** @param {unknown} credential */
export const registerPasskey = (credential) => api.post("/api/me/passkeys", { credential });
/** @param {string} token */
export const revertEmail = (token) => api.post("/api/email/revert", { token });
export const reauthRequest = () => api.post("/api/me/reauth/code/request", {});
/** @param {string} challengeId @param {string} code */
export const reauthVerify = (challengeId, code) => api.post("/api/me/reauth/code/verify", { challengeId, code });
/** @param {unknown} credential */
export const reauthPasskey = (credential) => api.post("/api/me/reauth/passkey", { credential });
