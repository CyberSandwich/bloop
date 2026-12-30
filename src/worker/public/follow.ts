// What the library's own batches carry for the public side (seam: public pages): an item follows its file or link in the
// batch that changes it, so no row is ever public after its private one went. The bucket follows after it (keep.ts).
// It imports only types: library/store.ts uses it, and public/store.ts builds its SQL on that module's.
import type { Db, Statement } from "../auth/db.ts";

/** The file or link of a public_item is in the trash, or its row is gone. */
const source = (test: (table: "library_file" | "library_link", id: string) => string): string =>
  `(${test("library_file", "file_id")} OR ${test("library_link", "link_id")})`;
const TRASHED = source(
  (table, id) => `EXISTS (SELECT 1 FROM ${table} s WHERE s.id = public_item.${id} AND s.trashed_at IS NOT NULL)`,
);
const LOST = source(
  (table, id) =>
    `(public_item.${id} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${table} s WHERE s.id = public_item.${id}))`,
);

/**
 * Last in every batch that trashes or deletes files or links, by whatever way they went. In the trash an item is Only
 * Me and keeps its address for Show Again; once the row is gone the address is dead for good. A restore gives nothing
 * back, so it needs no statement.
 */
export function followLibrary(db: Db, userId: string, now: number): Statement[] {
  const on = (sql: string, ...more: unknown[]) => db.prepare(sql).bind(userId, ...more);
  return [
    // First, while the rows still say what is about to change.
    on(
      `UPDATE public_page SET rev = max(rev + 1, ?2) WHERE user_id = ?1 AND EXISTS (
         SELECT 1 FROM public_item WHERE user_id = ?1 AND ((visibility != 'me' AND ${TRASHED}) OR ${LOST}))`,
      now,
    ),
    on(
      `UPDATE public_item SET visibility_was = visibility, visibility = 'me'
       WHERE user_id = ?1 AND visibility != 'me' AND ${TRASHED}`,
    ),
    on(
      `INSERT OR IGNORE INTO public_gone (slug, user_id, at)
       SELECT slug, user_id, ?2 FROM public_item WHERE user_id = ?1 AND ${LOST}`,
      now,
    ),
    on(`DELETE FROM public_open WHERE of_id IN (SELECT id FROM public_item WHERE user_id = ?1 AND ${LOST})`),
    on(`DELETE FROM public_item WHERE user_id = ?1 AND ${LOST}`),
  ];
}

/**
 * The account's public rows, before its own row goes and only once the bucket has closed them all (keep.ts): dead
 * addresses are kept as such, and `names` (each skeleton with its keyed hash) stay taken with no link to a person.
 */
export function eraseRows(
  db: Db,
  userId: string,
  names: readonly { skeleton: string; hash: string }[],
  now: number,
): Statement[] {
  const on = (sql: string, ...more: unknown[]) => db.prepare(sql).bind(userId, ...more);
  return [
    on(
      `INSERT OR IGNORE INTO public_gone (slug, user_id, at, removed_at)
       SELECT slug, user_id, ?2, ?2 FROM public_item WHERE user_id = ?1`,
      now,
    ),
    on(
      `DELETE FROM public_open WHERE of_id IN (
         SELECT id FROM public_item WHERE user_id = ?1 UNION ALL SELECT id FROM public_page WHERE user_id = ?1)`,
    ),
    on("DELETE FROM public_item WHERE user_id = ?1"),
    on("DELETE FROM public_section WHERE user_id = ?1"),
    on("DELETE FROM public_page WHERE user_id = ?1"),
    ...names.map(({ skeleton, hash }) =>
      on(
        `UPDATE public_name SET skeleton = ?3, name = NULL, user_id = NULL, current = 0, until = NULL
         WHERE user_id = ?1 AND skeleton = ?2`,
        skeleton,
        hash,
      ),
    ),
  ];
}
