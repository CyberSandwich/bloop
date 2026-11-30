// The one block-list check (seam: auth): an address a closed or banned account left behind. The table holds
// `v1:` + HMAC(CODE_PEPPER, email_norm), never the address, so it outlives the account without keeping it.
// Not `do/directory-rules.ts` `isBlocked`, which counts a claim's misses.
import type { Db } from "../auth/db.ts";
import { hmacHex } from "../ids.ts";

/** Without the pepper no hash can be made, so nothing can be shown clear: an address is then treated as blocked. */
export async function isEmailBlocked(db: Db, pepper: string | null, emailNorm: string): Promise<boolean> {
  if (!pepper) return true;
  const row = await db
    .prepare("SELECT 1 AS hit FROM email_block WHERE email_hash = ?")
    .bind(`v1:${await hmacHex(pepper, emailNorm)}`)
    .first();
  return row !== null;
}
