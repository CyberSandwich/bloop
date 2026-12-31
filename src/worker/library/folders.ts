// Library folders (seam: library): an adjacency list per user, a NULL parent at the top of a space (place.ts). Like
// store.ts every statement names the owner in its WHERE (LIB-01), so a foreign id is the same "not found" as an unknown
// one. Moves are move.ts; the trash is trash.ts.
import type { BatchDb, Db } from "../auth/db.ts";
import { newRef } from "../ids.ts";
import { touchDraft } from "../public/follow.ts";
import { folderName, numbered } from "./names.ts";
import { atPlace, type Space, spaceAt } from "./place.ts";
import { PARENT_LIVE } from "./store.ts";

export type FolderChange = "ok" | "not_found" | "bad_request";

/** A live folder of this owner, or null. */
export async function liveFolder(db: Db, userId: string, id: string) {
  return db
    .prepare(
      "SELECT id, parent_id AS parentId, space, name FROM library_folder WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL",
    )
    .bind(userId, id)
    .first<{ id: string; parentId: string | null; space: Space; name: string }>();
}

/** The folder and its ancestors, the top one first; empty for an unknown, foreign or trashed folder. */
export async function pathOf(db: Db, userId: string, id: string): Promise<{ id: string; name: string }[]> {
  const { results } = await db
    .prepare(
      `WITH RECURSIVE up(id, parent_id, name, d) AS (
         SELECT id, parent_id, name, 1 FROM library_folder WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL
         UNION ALL SELECT p.id, p.parent_id, p.name, up.d + 1 FROM library_folder p JOIN up ON p.id = up.parent_id
         WHERE p.user_id = ?1)
       SELECT id, name FROM up ORDER BY d DESC`,
    )
    .bind(userId, id)
    .all<{ id: string; name: string }>();
  return results;
}

interface TreeFolder {
  id: string;
  parentId: string | null;
  space: Space;
  name: string;
  createdAt: number;
  updatedAt: number;
}

/** Every live folder of both spaces, for the whole-library read. */
export async function folderTree(db: Db, userId: string): Promise<TreeFolder[]> {
  const { results } = await db
    .prepare(
      `SELECT id, parent_id AS parentId, space, name, created_at AS createdAt, updated_at AS updatedAt
       FROM library_folder WHERE user_id = ?1 AND trashed_at IS NULL ORDER BY name COLLATE NOCASE, id`,
    )
    .bind(userId)
    .all<TreeFolder>();
  return results;
}

/** The names the live folders at a place hold (lower-cased), other than `exceptId`. */
export async function siblingNames(
  db: Db,
  userId: string,
  parentId: string | null,
  space: Space,
  exceptId: string,
): Promise<Set<string>> {
  const { results } = await db
    .prepare(
      `SELECT name FROM library_folder WHERE user_id = ?1 AND ${atPlace("parent_id", 2, 3)} AND trashed_at IS NULL AND id != ?4`,
    )
    .bind(userId, parentId, space, exceptId)
    .all<{ name: string }>();
  return new Set(results.map((r) => r.name.toLowerCase()));
}

interface NewFolder {
  name: string;
  /** Null: the top of `space`; with a folder given, that folder's space counts. */
  parentId: string | null;
  space: Space;
}
type Made = { change: FolderChange; id?: string };

/** A new folder from a typed name (judged by `folderName`), placed as `insertFolder` does. */
export async function createFolder(
  db: BatchDb,
  userId: string,
  folder: NewFolder,
  now: number,
  caps: { depth: number; max: number },
): Promise<Made> {
  const name = folderName(folder.name);
  return name === null ? { change: "bad_request" } : insertFolder(db, userId, { ...folder, name }, now, caps);
}

/** A new folder named as `numbered` makes it unique among its siblings; the caps are the owner's depth and count. */
export async function insertFolder(
  db: BatchDb,
  userId: string,
  { name: wanted, parentId, space }: NewFolder,
  now: number,
  caps: { depth: number; max: number },
): Promise<Made> {
  if (parentId !== null) {
    const path = await pathOf(db, userId, parentId);
    if (path.length === 0) return { change: "not_found" };
    if (path.length >= caps.depth) return { change: "bad_request" };
  }
  const name = numbered(wanted, await siblingNames(db, userId, parentId, space, ""));
  const id = newRef();
  const [done] = await db.batch([
    db
      .prepare(
        `INSERT INTO library_folder (id, user_id, parent_id, name, created_at, updated_at, space)
         SELECT ?2, ?1, ?3, ?4, ?5, ?5, ${spaceAt(3, 7)}
         WHERE ${PARENT_LIVE} AND (SELECT count(*) FROM library_folder WHERE user_id = ?1) < ?6`,
      )
      .bind(userId, id, parentId, name, now, caps.max, space),
    touchDraft(db, userId, now, [id]),
  ]);
  return done?.meta.changes === 1 ? { change: "ok", id } : { change: "bad_request" };
}

export async function renameFolder(
  db: BatchDb,
  userId: string,
  id: string,
  raw: string,
  now: number,
): Promise<FolderChange> {
  const row = await liveFolder(db, userId, id);
  if (!row) return "not_found";
  const wanted = folderName(raw);
  if (wanted === null) return "bad_request";
  const name = numbered(wanted, await siblingNames(db, userId, row.parentId, row.space, id));
  const [done] = await db.batch([
    db
      .prepare("UPDATE library_folder SET name = ?3 WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL")
      .bind(userId, id, name),
    touchDraft(db, userId, now, [id]),
  ]);
  return done?.meta.changes === 1 ? "ok" : "not_found";
}

/** Why one id of a call over many was refused; the codes are the single-id routes' own. */
export type BatchCode =
  | "not_found"
  | "bad_request"
  | "quota_exceeded"
  | "library_full"
  | "service_busy"
  | "rate_limited"
  | "internal"
  | "folder_changed";

/** What a call over many ids came to: each id that landed, and each that did not with why (LIB-01: a foreign id is `not_found`). */
export interface Batch {
  done: string[];
  refused: { id: string; code: BatchCode }[];
}

/** The rows of `ids`, in the caller's order; each id with no row goes to `refused` as `not_found`. */
export function named<T extends { id: string }>(
  ids: readonly string[],
  rows: readonly T[],
  refused: Batch["refused"],
): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of ids) if (!byId.has(id)) refused.push({ id, code: "not_found" });
  return ids.flatMap((id) => byId.get(id) ?? []);
}
