// The statements that change a confirmed item, for the batches of Confirm, Undo All, a restore's comparison and the job
// that makes a file's words (seam: public pages).
//
// A write raises `rev` in its own batch (`bump`); project.ts then brings the public bucket in step. Each statement names
// the owner, so an id of somebody else's changes nothing. An address the owner gave up goes to `public_gone` in the batch
// that ends it: from then on that slug is never shown again, and nothing is ever copied under it.
import type { Db, Statement } from "../auth/db.ts";
import { newRef } from "../ids.ts";
import type { Visibility } from "./rows.ts";
import { ITEM_FROM, mayShow, type Open } from "./rule.ts";

/** Goes in every batch that changes what a page shows. It also passes a higher number a restore took back. */
export const bump = (db: Db, userId: string, now: number): Statement =>
  db.prepare("UPDATE public_page SET rev = max(rev + 1, ?2) WHERE user_id = ?1").bind(userId, now);

/** The addresses of the member's items that `where` picks (?1 the member, ?3 its value) are dead from here on. */
const endAddress = (db: Db, userId: string, now: number, where: string, value: string): Statement =>
  db
    .prepare(
      `INSERT OR IGNORE INTO public_gone (slug, user_id, at, item_id, source_id)
       SELECT slug, user_id, ?2, id, coalesce(file_id, link_id) FROM public_item WHERE user_id = ?1 AND ${where}`,
    )
    .bind(userId, now, value);

/** The items `ids` go, with their opens, and their addresses for good. */
export function dropItems(db: Db, userId: string, ids: readonly string[], now: number): Statement[] {
  if (ids.length === 0) return [];
  const where = "id IN (SELECT value FROM json_each(?3))";
  const named = JSON.stringify(ids);
  return [
    endAddress(db, userId, now, where, named),
    // ?2 stays bound to the same value as in `endAddress`, so one `where` serves all three.
    db
      .prepare(
        `DELETE FROM public_open WHERE ?2 IS NOT NULL
           AND of_id IN (SELECT id FROM public_item WHERE user_id = ?1 AND ${where})`,
      )
      .bind(userId, now, named),
    db.prepare(`DELETE FROM public_item WHERE user_id = ?1 AND ?2 IS NOT NULL AND ${where}`).bind(userId, now, named),
  ];
}

/**
 * Sets who sees each of `ids`. `me` ends an address. Shown again an item gets a new one, unless the old one never ended:
 * that is an item the trash took off, which comes back where it was.
 */
export function setVisibility(
  db: Db,
  userId: string,
  ids: readonly string[],
  to: Visibility,
  now: number,
): Statement[] {
  if (ids.length === 0) return [];
  if (to === "me") {
    const named = JSON.stringify(ids);
    return [
      endAddress(
        db,
        userId,
        now,
        "id IN (SELECT value FROM json_each(?3)) AND (visibility != 'me' OR visibility_was IS NOT NULL)",
        named,
      ),
      db
        .prepare(
          `UPDATE public_item SET visibility = 'me', visibility_was = NULL
           WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2))`,
        )
        .bind(userId, named),
    ];
  }
  const dead = "EXISTS (SELECT 1 FROM public_gone g WHERE g.slug = public_item.slug)";
  return [
    db
      .prepare(
        `UPDATE public_item SET visibility = ?3, visibility_was = NULL,
           slug = CASE WHEN ${dead} THEN x.value ->> 'slug' ELSE slug END,
           live_at = CASE WHEN ${dead} THEN NULL ELSE live_at END,
           copy_key = CASE WHEN ${dead} THEN NULL ELSE copy_key END
         FROM json_each(?2) x WHERE public_item.user_id = ?1 AND public_item.id = x.value ->> 'id'`,
      )
      .bind(userId, JSON.stringify(ids.map((id) => ({ id, slug: newRef() }))), to),
  ];
}

/**
 * The item of `from` shows `to` from here on, at its old address, with nothing decided about the new content, neither by
 * a check nor by a person. New content is checked anew. One that was taken down stays so, and one that a check refused
 * keeps that answer: what follows from a takedown is read from there.
 */
export const changeSource = (db: Db, userId: string, from: string, to: string, now: number): Statement =>
  db
    .prepare(
      `UPDATE public_item SET file_id = CASE WHEN file_id IS NULL THEN NULL ELSE ?3 END,
         link_id = CASE WHEN link_id IS NULL THEN NULL ELSE ?3 END, copy_key = NULL, kept_at = NULL,
         text_state = NULL, text_hash = NULL, passed_text = NULL, passed_pdf = NULL,
         calm_at = NULL, created_at = ?4,
         check_state = CASE WHEN hidden_at IS NULL OR check_state != 'refused' THEN 'waiting' ELSE check_state END,
         check_key = CASE WHEN hidden_at IS NOT NULL THEN check_key END,
         checked_at = CASE WHEN hidden_at IS NOT NULL THEN checked_at END,
         hidden_why = CASE WHEN hidden_at IS NOT NULL THEN hidden_why END,
         passed_id = CASE WHEN link_id IS NULL THEN passed_id END
       WHERE user_id = ?1 AND role = 'item' AND (file_id = ?2 OR link_id = ?2)`,
    )
    .bind(userId, from, to, now);

/**
 * For the job that makes a file's words, once it has ended: `hash` is of the object it stored, null when it made none.
 * Other words than a look has shown wait for one (rule.ts). Goes in one batch.
 */
export const textMade = (
  db: Db,
  fileId: string,
  state: "made" | "none" | "failed",
  hash: string | null,
  now: number,
): Statement[] => [
  db.prepare("UPDATE public_item SET text_state = ?2, text_hash = ?3 WHERE file_id = ?1").bind(fileId, state, hash),
  db
    .prepare(
      `UPDATE public_page SET rev = max(rev + 1, ?2)
       WHERE user_id IN (SELECT user_id FROM public_item WHERE file_id = ?1)`,
    )
    .bind(fileId, now),
];

/** The owner's files and links that visitors have, or will once checked: what the library says before a Replace. */
export async function publicSources(db: Db, userId: string, open: Open): Promise<Set<string>> {
  const { results } = await db
    .prepare(`SELECT coalesce(i.file_id, i.link_id) AS id FROM ${ITEM_FROM} WHERE i.user_id = ?1 AND ${mayShow(open)}`)
    .bind(userId)
    .all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}
