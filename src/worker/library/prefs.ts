// The account's library preferences (seam: library, LIB-17): one JSON object per user, saved only through the shared
// check the page uses, so what is stored is never larger or odder than what a page could have written.
import { isPrefs } from "../../../public/js/shared/prefs.js";
import type { Db } from "../auth/db.ts";

export type Prefs = Record<string, unknown>;

const parsed = (text: string | undefined): Prefs => {
  try {
    const value: unknown = JSON.parse(text ?? "{}");
    return isPrefs(value) ? (value as Prefs) : {};
  } catch {
    return {};
  }
};

export async function prefsOf(db: Db, userId: string): Promise<Prefs> {
  const row = await db
    .prepare("SELECT prefs FROM account_pref WHERE user_id = ?1")
    .bind(userId)
    .first<{ prefs: string }>();
  return parsed(row?.prefs);
}

/**
 * Merges the keys a page sent into the stored object (a key's value is replaced whole) and answers the result; null,
 * with nothing written, when the merged object would fail the shared check.
 */
export async function savePrefs(db: Db, userId: string, change: Prefs, now: number): Promise<Prefs | null> {
  if (!isPrefs({ ...(await prefsOf(db, userId)), ...change })) return null;
  const row = await db
    .prepare(
      `INSERT INTO account_pref (user_id, prefs, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (user_id) DO UPDATE SET prefs = json_patch(prefs, excluded.prefs), updated_at = excluded.updated_at
       RETURNING prefs`,
    )
    .bind(userId, JSON.stringify(change), now)
    .first<{ prefs: string }>();
  return parsed(row?.prefs);
}
