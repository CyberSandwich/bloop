// The auth routes the pages call, with their shapes (src/shared/protocol/account.ts): one file, so a change of the
// server's contract is one edit here.
import { createApi } from "../core/api.js";
import { withStepUp } from "./again.js";

/** The account codes (reauth_required, invite_cap, restore_too_late) reach a page as themselves, not as bad_request. */
export const api = createApi({ extra: async () => (await import("../shared/errors-app.js")).APP_ERRORS });

/**
 * A write that may ask for a fresh proof (again.js withStepUp); the step-up module loads only then.
 * @template {{ok: boolean, error?: string}} R
 * @param {() => Promise<R>} call
 * @returns {Promise<R>}
 */
export const withProof = (call) => withStepUp(call, async () => (await import("./stepup.js")).proveFresh());

/** A read of a route the server gates on a fresh proof (the admin panel), through the same step-up as a write. @param {string} path */
export const read = (path) => withProof(() => api.get(path));

export const me = () => api.get("/api/me");
export const signOut = () => api.post("/api/me/signout", {});
/** @type {ReturnType<typeof api.get> | undefined} */
let config;
/** The server's public settings, asked once per page: only an answer that came is kept, so a failed ask is asked again. */
export const authConfig = () => {
  config ??= api.get("/api/auth/config").then((res) => {
    if (!res.ok) config = undefined;
    return res;
  });
  return config;
};
/** The Turnstile site key from the config, null while the config or the key is missing. @returns {Promise<string | null>} */
const siteKey = () => authConfig().then((res) => (res.ok ? (res.value.turnstileSiteKey ?? null) : null));
/**
 * The widget of core/turnstile.js, loaded on the first intent (a field's focus, a tap), never at first paint.
 * @param {HTMLElement} host @param {string} action @param {() => Promise<string | null>} [key] where the site key comes from
 */
export function lazyTurnstile(host, action, key = siteKey) {
  /** @type {Promise<{token: () => Promise<string | null>}> | undefined} */
  let widget;
  const load = () =>
    (widget ??= import("../core/turnstile.js").then((m) => {
      const made = m.turnstile(host, action, key);
      made.warm();
      return made;
    }));
  return {
    warm: () =>
      void load().catch(() => {
        widget = undefined;
      }),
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
/** A password, answered with `second` where the account also asks for its app's code. No server route yet. @param {string} email @param {string} password @param {string | null} next */
export const signInPassword = (email, password, next) =>
  api.post("/api/auth/password", { email, password, ...(next ? { next } : {}) });
/** The code of an authenticator app, after the password. No server route yet. @param {string} code */
export const verifySecond = (code) => api.post("/api/auth/second", { code });
/** The code mailed after a Google or Microsoft sign-in; the sealed cookie names its challenge. @param {string} code */
export const verifyOidc = (code) => api.post("/api/auth/oidc/verify", { code });
export const connections = () => api.get("/api/me/connections");
/** The provider's authorize URL; the page then goes there. @param {string} provider */
export const connectStart = (provider) => api.post(`/api/me/connections/${provider}/start`, {});
/** @param {string} id */
export const disconnect = (id) => api.call("DELETE", `/api/me/connections/${encodeURIComponent(id)}`);
/** What a report is about, as visitors read it (the report itself: report.js). @param {string} query */
export const namedReport = (query) => api.get(`/api/reports/named?${query}`);
/** @param {string} token */
export const peekInvite = (token) => api.post("/api/invite/peek", { token });
/** @param {string} token @param {string} turnstile */
export const acceptInvite = (token, turnstile) => api.post("/api/invite/accept", { token, turnstile });
/** @param {string} challengeId @param {string} code */
export const verifyInvite = (challengeId, code) => api.post("/api/invite/verify", { challengeId, code });
/** @param {"signin" | "reauth"} [purpose] */
export const signInOptions = (purpose = "signin") => api.post("/api/auth/passkey/options", { purpose });
/** @param {string} challengeId @param {unknown} credential @param {string | null} next */
export const signInPasskey = (challengeId, credential, next) =>
  api.post("/api/auth/passkey/verify", { challengeId, credential, ...(next ? { next } : {}) });
export const registerOptions = () => api.post("/api/me/passkeys/options", {});
/** @param {string} challengeId @param {unknown} credential */
export const registerPasskey = (challengeId, credential) => api.post("/api/me/passkeys", { challengeId, credential });
/** @param {string} token */
export const revertEmail = (token) => api.post("/api/email/revert", { token });
export const reauthRequest = () => api.post("/api/me/reauth/code/request", {});
/** @param {string} challengeId @param {string} code */
export const reauthVerify = (challengeId, code) => api.post("/api/me/reauth/code/verify", { challengeId, code });
/** @param {string} challengeId @param {unknown} credential */
export const reauthPasskey = (challengeId, credential) =>
  api.post("/api/me/reauth/passkey", { challengeId, credential });
