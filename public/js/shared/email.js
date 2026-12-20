// The one email rule (ADR 0013): the Worker (src/worker/auth/email-norm.ts re-exports it) and the sign-in page use it, so a
// page never accepts an address the server then refuses.
const MAX_EMAIL_CHARS = 254;

/**
 * Trimmed, lowercased, at most 254 characters, printable ASCII only, one `@` with text on both sides and a dot in the
 * domain. A non-ASCII address is refused, so no confusable makes a second account for a same-looking address. No dot or
 * plus folding. Null when the address is not acceptable.
 * @param {string} raw @returns {string | null}
 */
export function normalizeEmail(raw) {
  const email = raw.trim().toLowerCase();
  if (email.length === 0 || email.length > MAX_EMAIL_CHARS) return null;
  for (let i = 0; i < email.length; i++) {
    const code = email.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) return null;
  }
  const at = email.indexOf("@");
  if (at < 1 || at !== email.lastIndexOf("@")) return null;
  const domain = email.slice(at + 1);
  const dot = domain.indexOf(".");
  return dot > 0 && !domain.endsWith(".") ? email : null;
}
