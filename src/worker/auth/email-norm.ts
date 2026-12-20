// The one email normalizer (ADR 0013): email_norm, ADMIN_EMAILS, TEST_EMAILS, invites, codes and the waitlist all use it.
// The rule itself is public/js/shared/email.js, which the sign-in page shares; this file adds the server's helpers.
import { normalizeEmail } from "../../../public/js/shared/email.js";

export { normalizeEmail };

/** `a•••@example.com`: enough for its owner to recognize, too little to enumerate. Input is a normalized address. */
export const maskEmail = (emailNorm: string): string => {
  const at = emailNorm.lastIndexOf("@");
  return `${emailNorm.slice(0, 1)}•••${emailNorm.slice(at)}`;
};

/** A comma-separated secret (ADMIN_EMAILS, TEST_EMAILS) as a set of normalized addresses. An entry that fails is skipped, so it admits nobody. */
export function emailSet(list: string | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  for (const part of (list ?? "").split(",")) {
    const email = normalizeEmail(part);
    if (email) out.add(email);
  }
  return out;
}
