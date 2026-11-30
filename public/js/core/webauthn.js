// The browser side of a passkey ceremony (loaded on intent, never at first paint). The server's options arrive as JSON
// with base64url fields; the credential goes back the same way. A canceled sheet, an error or no support is `null`:
// nothing changed, and the caller says nothing.

/** @param {string} s @returns {Uint8Array<ArrayBuffer>} */
const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
/** @param {ArrayBuffer | null | undefined} buf */
const text = (buf) =>
  buf
    ? btoa(String.fromCharCode(...new Uint8Array(buf)))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "")
    : null;
/** @param {{id: string}[] | undefined} list */
const withIds = (list) => list?.map((c) => ({ ...c, id: bytes(c.id) }));

// Untyped on purpose: the test project checks this file without the DOM types.
const browser = () => /** @type {any} */ (globalThis);

/** The fields every credential carries, creation or assertion. @param {any} c */
const common = (c) => ({
  id: c.id,
  rawId: text(c.rawId),
  type: c.type,
  clientExtensionResults: c.getClientExtensionResults?.() ?? {},
  ...(c.authenticatorAttachment ? { authenticatorAttachment: c.authenticatorAttachment } : {}),
});

/** A user-verifying authenticator is on this device and the browser can ask it. */
export async function available() {
  try {
    return (await browser().PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.()) === true;
  } catch {
    return false;
  }
}

/** Saves a passkey: the credential to post, or null. @param {any} options */
export async function create(options) {
  try {
    const made = await browser().navigator.credentials.create({
      publicKey: {
        ...options,
        challenge: bytes(options.challenge),
        user: { ...options.user, id: bytes(options.user.id) },
        excludeCredentials: withIds(options.excludeCredentials),
      },
    });
    if (!made) return null;
    return {
      ...common(made),
      response: {
        clientDataJSON: text(made.response.clientDataJSON),
        attestationObject: text(made.response.attestationObject),
        transports: made.response.getTransports?.() ?? [],
      },
    };
  } catch {
    return null;
  }
}

/** Proves a passkey: the assertion to post, or null. @param {any} options */
export async function get(options) {
  try {
    const got = await browser().navigator.credentials.get({
      publicKey: {
        ...options,
        challenge: bytes(options.challenge),
        allowCredentials: withIds(options.allowCredentials),
      },
    });
    if (!got) return null;
    return {
      ...common(got),
      response: {
        clientDataJSON: text(got.response.clientDataJSON),
        authenticatorData: text(got.response.authenticatorData),
        signature: text(got.response.signature),
        userHandle: text(got.response.userHandle),
      },
    };
  } catch {
    return null;
  }
}
