// The one block-list check (seam: auth): an address a closed or banned account left behind. The table holds
// `v1:` + HMAC(CODE_PEPPER, email_norm), never the address, so it outlives the account without keeping it.
// Not `do/directory-rules.ts` `isBlocked`, which counts a claim's misses.
import type { Db, Statement } from "../auth/db.ts";
import { hmacHex } from "../ids.ts";

const blockHash = async (pepper: string, emailNorm: string): Promise<string> =>
  `v1:${await hmacHex(pepper, emailNorm)}`;

/** Without the pepper no hash can be made, so nothing can be shown clear: an address is then treated as blocked. */
export async function isEmailBlocked(db: Db, pepper: string | null, emailNorm: string): Promise<boolean> {
  if (!pepper) return true;
  const row = await db
    .prepare("SELECT 1 AS hit FROM email_block WHERE email_hash = ?")
    .bind(await blockHash(pepper, emailNorm))
    .first();
  return row !== null;
}

/**
 * The one writer of the list, as a change for `loggedBatch`: `when` holds only if it would change something, and
 * `target` is what the log names, so no log row holds the address either. `only`: a condition the block itself needs
 * where it goes with another change.
 */
export async function blockChange(
  db: Db,
  pepper: string,
  emailNorm: string,
  blocked: boolean,
  at: number,
  only: { sql: string; binds: readonly unknown[] } = { sql: "1", binds: [] },
) {
  const target = await blockHash(pepper, emailNorm);
  const when = {
    sql: `${blocked ? "NOT " : ""}EXISTS (SELECT 1 FROM email_block WHERE email_hash = ?)`,
    binds: [target],
  };
  const write: Statement = blocked
    ? db
        .prepare(
          `INSERT OR IGNORE INTO email_block (email_hash, reason, created_at) SELECT ?, 'banned', ? WHERE ${only.sql}`,
        )
        .bind(target, at, ...only.binds)
    : db.prepare("DELETE FROM email_block WHERE email_hash = ?").bind(target);
  return { target, when, write };
}
