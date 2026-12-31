// Every library_link read and write (seam: library). Like store.ts and folders.ts each statement names the owner in its
// WHERE (LIB-01), every write is one guarded UPDATE or a guarded INSERT, and a link follows the trash exactly as a file
// does: trashed_via names the top folder, and a restore reads that mark. Link names are unique among the live links of
// one folder, judged without case; files and folders keep their own sets.
import { DAY_MS } from "../../../public/js/shared/units.js";
import type { BatchDb, Db, Statement } from "../auth/db.ts";
import { touchDraft } from "../public/follow.ts";
import { folderName, numbered } from "./names.ts";
import { atPlace, backInPlace, listed, type Space, spaceAt } from "./place.ts";
import { among, PARENT_LIVE, type Pinned, RESTORE_MARGIN_MS, sessionAlive } from "./store.ts";

export interface LinkRow {
  id: string;
  url: string;
  name: string;
  title: string | null;
  site: string | null;
  iconKey: string | null;
  picKey: string | null;
  folderId: string | null;
  space: Space;
  createdAt: number;
  updatedAt: number;
  trashedAt: number | null;
  purgeAfter: number | null;
}

const COLUMNS = `id, url, name, title, site, icon_key AS iconKey, pic_key AS picKey, folder_id AS folderId, space,
  created_at AS createdAt, updated_at AS updatedAt, trashed_at AS trashedAt, purge_after AS purgeAfter`;

/** Where a link's fetched assets live: one prefix per link, so the purge empties it whatever was stored. */
export const linkPrefix = (userId: string, id: string): string => `u/${userId}/l/${id}/`;

export async function linkRow(db: Db, userId: string, id: string): Promise<LinkRow | null> {
  return db
    .prepare(`SELECT ${COLUMNS} FROM library_link WHERE user_id = ?1 AND id = ?2 AND ${listed()}`)
    .bind(userId, id)
    .first<LinkRow>();
}

/** The owner's links in one view, for the whole-library read: every live link, or the trash's own rows. */
export async function allLinks(db: Db, userId: string, view: "files" | "trash"): Promise<LinkRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM library_link WHERE user_id = ?1 AND trashed_at IS ${view === "trash" ? "NOT NULL AND trashed_via IS NULL" : "NULL"} AND ${listed()}
       ORDER BY created_at, id`,
    )
    .bind(userId)
    .all<LinkRow>();
  return results;
}

/**
 * A live link read on behalf of a phone session: the link not in the trash, its owner active and unsuspended, and that
 * session alive, as for a file. ?2 is the session's public id, ?3 the time.
 */
const PINNED_LINK_SQL = `library_link.trashed_at IS NULL
  AND EXISTS (SELECT 1 FROM app_user u WHERE u.id = library_link.user_id AND u.status = 'active' AND u.suspended_at IS NULL)
  AND ${sessionAlive("library_link.user_id")}`;

/** The links a room may be shown for the pinned owner, newest first: all of them, on their page too, or only `id`. */
export async function roomLinks(db: Db, userId: string, pinned: Pinned, id: string | null = null): Promise<LinkRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM library_link WHERE user_id = ?1 AND ${PINNED_LINK_SQL}
         AND ((?4 IS NULL AND ${listed()}) OR id = ?4)
       ORDER BY created_at DESC, id`,
    )
    .bind(userId, pinned.publicId, pinned.now, id)
    .all<LinkRow>();
  return results;
}

/** The names the owner's live links at a place hold (lower-cased), other than `exceptId`. */
export async function heldNames(
  db: Db,
  userId: string,
  folderId: string | null,
  space: Space,
  exceptId: string,
): Promise<Set<string>> {
  const { results } = await db
    .prepare(
      `SELECT name FROM library_link WHERE user_id = ?1 AND ${atPlace("folder_id", 2, 3)} AND trashed_at IS NULL AND id != ?4`,
    )
    .bind(userId, folderId, space, exceptId)
    .all<{ name: string }>();
  return new Set(results.map((r) => r.name.toLowerCase()));
}

/** What the fetch found, written once: the link's name stands only while it is the first one (a rename in between wins). */
export async function describedLink(
  db: BatchDb,
  userId: string,
  id: string,
  first: string,
  found: {
    name: string | null;
    title: string | null;
    site: string | null;
    iconKey: string | null;
    picKey: string | null;
  },
  now: number,
): Promise<void> {
  const row = await linkRow(db, userId, id);
  if (!row || row.trashedAt !== null) return;
  const wanted = found.name === null || row.name !== first ? null : folderName(found.name);
  const name = wanted === null ? row.name : numbered(wanted, await heldNames(db, userId, row.folderId, row.space, id));
  await db.batch([
    db
      .prepare(
        `UPDATE library_link SET name = ?3, title = ?4, site = ?5, icon_key = ?6, pic_key = ?7, updated_at = ?8
         WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL`,
      )
      .bind(userId, id, name, found.title, found.site, found.iconKey, found.picKey, now),
    ...(name === row.name ? [] : [touchDraft(db, userId, now, [id])]),
  ]);
}

export type LinkChange = "ok" | "not_found" | "bad_request";

export async function renameLink(
  db: BatchDb,
  userId: string,
  id: string,
  raw: string,
  now: number,
): Promise<LinkChange> {
  const row = await linkRow(db, userId, id);
  if (!row || row.trashedAt !== null) return "not_found";
  const wanted = folderName(raw);
  if (wanted === null) return "bad_request";
  const name = numbered(wanted, await heldNames(db, userId, row.folderId, row.space, id));
  const [done] = await db.batch([
    db
      .prepare("UPDATE library_link SET name = ?3 WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL")
      .bind(userId, id, name),
    touchDraft(db, userId, now, [id]),
  ]);
  return done?.meta.changes === 1 ? "ok" : "not_found";
}

export const moveLinkStatement = (
  db: Db,
  userId: string,
  id: string,
  to: string | null,
  space: Space,
  name: string,
): Statement =>
  db
    .prepare(
      `UPDATE library_link SET space = ${spaceAt(3, 5)}, folder_id = ?3, name = ?4 WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL AND ${PARENT_LIVE}`,
    )
    .bind(userId, id, to, name, space);

export const trashLinkStatement = (db: Db, userId: string, id: string, now: number, trashDays: number): Statement =>
  db
    .prepare(
      "UPDATE library_link SET trashed_at = ?3, purge_after = ?4 WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL",
    )
    .bind(userId, id, now, now + trashDays * DAY_MS);

/** Back from the trash while more than the margin from due; a link whose folder is in the trash (or gone) returns to the top of its space. */
export const restoreLinkStatement = (db: Db, userId: string, id: string, now: number): Statement =>
  db
    .prepare(
      `UPDATE library_link SET trashed_at = NULL, purge_after = NULL, ${backInPlace("library_link")}
       WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NOT NULL AND trashed_via IS NULL AND purge_after > ?3`,
    )
    .bind(userId, id, now + RESTORE_MARGIN_MS);

/** Those of the owner's links `ids` that have a stored picture. */
export async function pictured(db: Db, userId: string, ids: readonly string[]): Promise<Set<string>> {
  const rows = await among<{ id: string }>(
    db,
    userId,
    ids,
    "SELECT id FROM library_link WHERE user_id = ?1 AND pic_key IS NOT NULL",
  );
  return new Set(rows.map((r) => r.id));
}

/** The key of a live link's asset for the member's session that asks, or that minted the token (`PINNED_LINK_SQL`). */
export async function linkAssetKey(db: Db, id: string, rel: "icon" | "pic", session: Pinned): Promise<string | null> {
  const row = await db
    .prepare(`SELECT ${rel}_key AS key FROM library_link WHERE id = ?1 AND ${PINNED_LINK_SQL}`)
    .bind(id, session.publicId, session.now)
    .first<{ key: string | null }>();
  return row?.key ?? null;
}
