// The Trusted Types policies. Each page's CSP names the one it needs and no other (src/worker/headers.ts): the sign-in
// and report pages `bloop-turnstile` (the one script they load from another origin). A policy passes only the URLs
// listed for it. The screen and library CSPs name `bloop-worker`, which no code creates until a viewer starts a Worker.

/** @param {string} name @param {Set<string>} allowed @returns {(url: string) => string} */
function urlPolicy(name, allowed) {
  /** @type {{createScriptURL(url: string): string} | null | undefined} */
  let policy;
  return (url) => {
    if (!allowed.has(url)) throw new TypeError("script URL not allowed");
    const factory = /** @type {any} */ (globalThis).trustedTypes;
    // A browser without Trusted Types takes the plain string: there is no sink check to satisfy.
    policy ??= factory
      ? factory.createPolicy(name, {
          createScriptURL: (/** @type {string} */ u) => {
            if (!allowed.has(u)) throw new TypeError("script URL not allowed");
            return u;
          },
        })
      : null;
    return policy ? policy.createScriptURL(url) : url;
  };
}

/** The one script a page loads from Turnstile's origin. */
export const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** The Turnstile script URL as a Trusted Types script URL. @type {(url: string) => string} */
export const turnstileUrl = urlPolicy("bloop-turnstile", new Set([TURNSTILE_SCRIPT]));
