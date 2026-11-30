// The Trusted Types policies. Each page's CSP names the one it needs and no other (src/worker/headers.ts): the screen
// and library pages `bloop-worker` (`new Worker(url)` is a script-URL sink), the sign-in and report pages
// `bloop-turnstile` (the one script they load from another origin). A policy passes only the URLs listed for it.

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

/**
 * TRANSITIONAL(viewers): the first viewer that starts a Worker adds its file.
 * The exact worker script URLs the viewers may start. A viewer adds its own file here and nothing else can become a Worker.
 * @public
 */
export const WORKER_URLS = new Set(/** @type {string[]} */ ([]));

/**
 * TRANSITIONAL(viewers): the first viewer that starts a Worker calls it.
 * The worker URL as a Trusted Types script URL, or a thrown error when it is not listed.
 * @type {(url: string) => string}
 * @public
 */
export const workerUrl = urlPolicy("bloop-worker", WORKER_URLS);

/** The one script a page loads from Turnstile's origin. */
export const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** The Turnstile script URL as a Trusted Types script URL. @type {(url: string) => string} */
export const turnstileUrl = urlPolicy("bloop-turnstile", new Set([TURNSTILE_SCRIPT]));
