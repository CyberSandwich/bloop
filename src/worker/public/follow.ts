// What the library's own batches carry for the public side (seam: public pages): an item follows its file or link in the
// batch that changes it, so no row is ever public after its private one went. The bucket follows after it (keep.ts).
// Beside types it imports only the units and place.ts, which imports only types: library/store.ts uses it.
import { DAY_MS } from "../../../public/js/shared/units.js";
import type { Db, Statement } from "../auth/db.ts";
import { spaceHere } from "../library/place.ts";

/** The file or link of a public_item is in the trash or off the page, or its row is gone. */
const source = (test: (table: "library_file" | "library_link", id: string) => string): string =>
  `(${test("library_file", "file_id")} OR ${test("library_link", "link_id")})`;
const AWAY = source(
  (table, id) =>
    `EXISTS (SELECT 1 FROM ${table} s WHERE s.id = public_item.${id} AND (s.trashed_at IS NOT NULL OR s.space IS NULL))`,
);
const LOST = source(
  (table, id) =>
    `(public_item.${id} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${table} s WHERE s.id = public_item.${id}))`,
);

/** For what goes to the trash because of what became of another row, whose own time there it takes where it has one. */
const TRASH_MS = 30 * DAY_MS;
/**
 * What took a replaced file's place on the page is itself off it: visitors lose the replaced one too. It lies in the trash
 * from here on as if it had been put there, for an Undo to bring back.
 */
const withSuccessor = (table: "library_file" | "library_link"): string =>
  `UPDATE ${table} SET trashed_at = ?2, replaced_by = NULL, space = ${spaceHere(table, "'page'")},
     purge_after = max(?2 + 1, COALESCE((SELECT n.purge_after FROM ${table} n WHERE n.id = ${table}.replaced_by), ?2 + ${TRASH_MS}))
   WHERE user_id = ?1 AND space = 'replaced' AND trashed_at IS NULL AND NOT EXISTS (
     SELECT 1 FROM ${table} n WHERE n.id = ${table}.replaced_by AND n.trashed_at IS NULL AND n.space = 'page')`;

/**
 * What lies on the page again and was not given back to visitors waits for the next Confirm. A later trashing takes
 * nothing from them, so its Undo has nothing to give: `me` in `visibility_was` says that, and that the address still holds.
 */
const cameBack = (db: Db, userId: string): Statement =>
  db
    .prepare(
      `UPDATE public_item SET visibility_was = 'me' WHERE user_id = ?1 AND visibility = 'me' AND visibility_was != 'me' AND NOT ${AWAY}`,
    )
    .bind(userId);

/**
 * Last in every batch that trashes, moves, restores or deletes files or links, by whatever way they went. In the trash or off the
 * page an item is Only Me and keeps its address, for an Undo; once the row is gone the address is dead for good.
 */
export function followLibrary(db: Db, userId: string, now: number): Statement[] {
  const on = (sql: string, ...more: unknown[]) => db.prepare(sql).bind(userId, ...more);
  return [
    on(withSuccessor("library_file"), now),
    on(withSuccessor("library_link"), now),
    cameBack(db, userId),
    // Before the items change, while they still say what is about to.
    on(
      `UPDATE public_page SET rev = max(rev + 1, ?2) WHERE user_id = ?1 AND EXISTS (
         SELECT 1 FROM public_item WHERE user_id = ?1 AND ((visibility != 'me' AND ${AWAY}) OR ${LOST}))`,
      now,
    ),
    on(
      `UPDATE public_item SET visibility_was = visibility, visibility = 'me'
       WHERE user_id = ?1 AND visibility != 'me' AND ${AWAY}`,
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
 * The page's draft moved (`draft_rev`), if one of `ids` lies on it: goes in every batch that places, renames, trashes or
 * restores files, links or folders. A move may leave the page or come onto it, so it has this before and behind it.
 */
export const touchDraft = (db: Db, userId: string, now: number, ids: readonly string[]): Statement => {
  const onPage = (["library_file", "library_link", "library_folder"] as const).map(
    (table) =>
      `SELECT 1 FROM ${table} WHERE user_id = ?1 AND space = 'page' AND id IN (SELECT value FROM json_each(?3))`,
  );
  return db
    .prepare(
      `UPDATE public_page SET draft_rev = max(draft_rev + 1, ?2) WHERE user_id = ?1 AND EXISTS (${onPage.join(" UNION ALL ")})`,
    )
    .bind(userId, now, JSON.stringify(ids));
};

/**
 * Behind an Undo's restore of `ids`: visitors have again what the trash took from them, and nothing they did not have.
 * It is what was confirmed and looked at; a file that came back another way waits for the next Confirm.
 */
export const showAgain = (db: Db, userId: string, now: number, ids: readonly string[]): Statement[] => {
  const back = `user_id = ?1 AND visibility = 'me' AND visibility_was != 'me' AND ${source(
    (table, id) =>
      `EXISTS (SELECT 1 FROM ${table} s WHERE s.id = public_item.${id} AND s.trashed_at IS NULL AND s.space = 'page'
         AND s.id IN (SELECT value FROM json_each(?2)))`,
  )}`;
  const named = JSON.stringify(ids);
  return [
    db
      .prepare(
        `UPDATE public_page SET rev = max(rev + 1, ?3) WHERE user_id = ?1 AND EXISTS (SELECT 1 FROM public_item WHERE ${back})`,
      )
      .bind(userId, named, now),
    db
      .prepare(`UPDATE public_item SET visibility = visibility_was, visibility_was = NULL WHERE ${back}`)
      .bind(userId, named),
  ];
};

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
