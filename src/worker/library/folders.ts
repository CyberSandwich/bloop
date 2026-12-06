// Library folders (seam: library): an adjacency list per user, root = NULL parent. Like store.ts every statement names the
// owner in its WHERE (LIB-01), so a foreign id is the same "not found" as an unknown one. A move refuses a target inside
// the moved folder's own subtree with a recursive CTE, and the UPDATE repeats that test, so two racing moves cannot form
// a loop. A trashed folder stamps its whole subtree in one batch (`trashed_via` names the top folder), and a restore
// reads that mark, so the subtree comes back in one step.
import { DAY_MS } from "../../../public/js/shared/units.js";
import type { BatchDb, Db, Statement } from "../auth/db.ts";
import { newRef } from "../ids.ts";
import { folderName, natural, numbered, suffixed } from "./names.ts";
import { chunks, countedFile, marks, RESTORE_MARGIN_MS, restoreStatement, trashStatement } from "./store.ts";

/** The deepest a folder tree can be: the config's upper bound for LIBRARY_FOLDER_DEPTH. */
const MAX_DEPTH = 32;

export type FolderChange = "ok" | "not_found" | "bad_request";

export interface FolderWire {
  id: string;
  name: string;
  /** What is inside: its files and folders; in the trash, the rows the trashed folder took with it. */
  items: number;
  purgeAfter?: number;
}

/** `seed` rows and every folder below them, with their depth; ?1 is the owner. */
const subtreeOf = (seed: string): string =>
  `WITH RECURSIVE sub(id, d) AS (${seed} UNION ALL SELECT c.id, sub.d + 1 FROM library_folder c JOIN sub ON c.parent_id = sub.id WHERE c.user_id = ?1)`;
const BELOW_2 = `${subtreeOf("SELECT ?2, 1")} SELECT id FROM sub`;
/** The levels ?2's subtree takes, and the levels from the root down to ?3. */
const HEIGHT_2 = `${subtreeOf("SELECT ?2, 1")} SELECT COALESCE(MAX(d), 0) FROM sub`;
const DEPTH_3 = `WITH RECURSIVE up(id, parent_id, d) AS (
  SELECT id, parent_id, 1 FROM library_folder WHERE id = ?3 AND user_id = ?1
  UNION ALL SELECT p.id, p.parent_id, up.d + 1 FROM library_folder p JOIN up ON p.id = up.parent_id WHERE p.user_id = ?1)
  SELECT COALESCE(MAX(d), 0) FROM up`;

/** The owner's rows among `ids`, as `select` reads them, in calls under D1's bind limit. `select` ends in a WHERE on ?1, the owner. */
async function among<T>(db: Db, userId: string, ids: readonly string[], select: string): Promise<T[]> {
  const found: T[] = [];
  for (const part of chunks(ids)) {
    const { results } = await db
      .prepare(`${select} AND id IN (${marks(2, part.length)})`)
      .bind(userId, ...part)
      .all<T>();
    found.push(...results);
  }
  return found;
}

/** A live folder of this owner, or null. */
export async function liveFolder(db: Db, userId: string, id: string) {
  return db
    .prepare(
      "SELECT id, parent_id AS parentId, name FROM library_folder WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL",
    )
    .bind(userId, id)
    .first<{ id: string; parentId: string | null; name: string }>();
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

/**
 * The folders directly inside `parentId` (null: the root), or in the trash view the trash's top folders. A trashed
 * folder that is due (Delete Now, or its time passed) is already going, so it is not listed.
 */
export async function childFolders(
  db: Db,
  userId: string,
  parentId: string | null,
  view: "files" | "trash",
  now: number,
  reverse = false,
): Promise<FolderWire[]> {
  const trash = view === "trash";
  const { results } = await db
    .prepare(
      `SELECT f.id, f.name, f.purge_after AS purgeAfter,
         (SELECT count(*) FROM library_file x WHERE x.user_id = f.user_id AND ${countedFile("x.status")}
            AND ${trash ? "x.trashed_via = f.id" : "x.folder_id = f.id AND x.trashed_at IS NULL"})
         + (SELECT count(*) FROM library_folder c WHERE c.user_id = f.user_id
            AND ${trash ? "c.trashed_via = f.id" : "c.parent_id = f.id AND c.trashed_at IS NULL"}) AS items
       FROM library_folder f WHERE f.user_id = ?1 AND ${
         trash
           ? "f.trashed_at IS NOT NULL AND f.trashed_via IS NULL AND f.purge_after > ?2"
           : "f.trashed_at IS NULL AND f.parent_id IS ?2"
       }`,
    )
    .bind(userId, trash ? now : parentId)
    .all<{ id: string; name: string; items: number; purgeAfter: number | null }>();
  // Natural order, like the files' name sort; folders stay above the files whatever the sort and its direction.
  const order = (a: { name: string }, b: { name: string }) => natural.compare(a.name, b.name) * (reverse ? -1 : 1);
  return results
    .sort((a, b) => order(a, b) || (a.id < b.id ? -1 : 1))
    .map(({ purgeAfter, ...f }) => (trash && purgeAfter !== null ? { ...f, purgeAfter } : f));
}

/** Every live folder, for the move sheet and the whole-library read. */
export async function folderTree(
  db: Db,
  userId: string,
): Promise<{ id: string; parentId: string | null; name: string; createdAt: number; updatedAt: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT id, parent_id AS parentId, name, created_at AS createdAt, updated_at AS updatedAt
       FROM library_folder WHERE user_id = ?1 AND trashed_at IS NULL ORDER BY name COLLATE NOCASE, id`,
    )
    .bind(userId)
    .all<{ id: string; parentId: string | null; name: string; createdAt: number; updatedAt: number }>();
  return results;
}

async function siblingNames(db: Db, userId: string, parentId: string | null, exceptId: string): Promise<Set<string>> {
  const { results } = await db
    .prepare(
      "SELECT name FROM library_folder WHERE user_id = ?1 AND parent_id IS ?2 AND trashed_at IS NULL AND id != ?3",
    )
    .bind(userId, parentId, exceptId)
    .all<{ name: string }>();
  return new Set(results.map((r) => r.name.toLowerCase()));
}

const PARENT_LIVE =
  "(?3 IS NULL OR EXISTS (SELECT 1 FROM library_folder WHERE id = ?3 AND user_id = ?1 AND trashed_at IS NULL))";

/** A new folder, named as `numbered` makes it unique among its siblings; the caps are the owner's depth and count. */
export async function createFolder(
  db: Db,
  userId: string,
  raw: string,
  parentId: string | null,
  now: number,
  caps: { depth: number; max: number },
): Promise<{ change: FolderChange; id?: string }> {
  const wanted = folderName(raw);
  if (wanted === null) return { change: "bad_request" };
  if (parentId !== null) {
    const path = await pathOf(db, userId, parentId);
    if (path.length === 0) return { change: "not_found" };
    if (path.length >= caps.depth) return { change: "bad_request" };
  }
  const name = numbered(wanted, await siblingNames(db, userId, parentId, ""));
  const id = newRef();
  const done = await db
    .prepare(
      `INSERT INTO library_folder (id, user_id, parent_id, name, created_at, updated_at)
       SELECT ?2, ?1, ?3, ?4, ?5, ?5 WHERE ${PARENT_LIVE} AND (SELECT count(*) FROM library_folder WHERE user_id = ?1) < ?6`,
    )
    .bind(userId, id, parentId, name, now, caps.max)
    .run();
  return done.meta.changes === 1 ? { change: "ok", id } : { change: "bad_request" };
}

export async function renameFolder(db: Db, userId: string, id: string, raw: string): Promise<FolderChange> {
  const row = await liveFolder(db, userId, id);
  if (!row) return "not_found";
  const wanted = folderName(raw);
  if (wanted === null) return "bad_request";
  const name = numbered(wanted, await siblingNames(db, userId, row.parentId, id));
  const done = await db
    .prepare("UPDATE library_folder SET name = ?3 WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL")
    .bind(userId, id, name)
    .run();
  return done.meta.changes === 1 ? "ok" : "not_found";
}

/**
 * Files and folders into `to` (null: the root). All or nothing as far as the checks go: a foreign or trashed id, a target
 * inside a moved folder (or the folder itself), or a result deeper than `depthMax` refuses the whole move. A name that
 * clashes at the destination is numbered, as a new one is.
 */
export async function moveItems(
  db: BatchDb,
  userId: string,
  items: { files: readonly string[]; folders: readonly string[]; to: string | null },
  now: number,
  depthMax: number,
): Promise<FolderChange> {
  const files = [...new Set(items.files)];
  const folders = [...new Set(items.folders)];
  const { to } = items;
  const target = to === null ? [] : await pathOf(db, userId, to);
  if (to !== null && target.length === 0) return "not_found";
  type Named = { id: string; name: string; at: string | null };
  const [fileRows, folderRows] = await Promise.all([
    among<Named>(
      db,
      userId,
      files,
      "SELECT id, name, folder_id AS at FROM library_file WHERE user_id = ?1 AND trashed_at IS NULL AND status != 'purged'",
    ),
    among<Named>(
      db,
      userId,
      folders,
      "SELECT id, name, parent_id AS at FROM library_folder WHERE user_id = ?1 AND trashed_at IS NULL",
    ),
  ]);
  if (fileRows.length !== files.length || folderRows.length !== folders.length) return "not_found";
  if (folders.length) {
    const seen = await db
      .prepare(
        `${subtreeOf(`SELECT id, 1 FROM library_folder WHERE user_id = ?1 AND id IN (${marks(3, folders.length)})`)}
         SELECT COALESCE(MAX(d), 0) AS height, COALESCE(MAX(id = ?2), 0) AS inside FROM sub`,
      )
      .bind(userId, to ?? "", ...folders)
      .first<{ height: number; inside: number }>();
    if (!seen || seen.inside || target.length + seen.height > depthMax) return "bad_request";
  }
  const [fileNames, folderNames] = await Promise.all([
    db
      .prepare(
        "SELECT name FROM library_file WHERE user_id = ?1 AND folder_id IS ?2 AND trashed_at IS NULL AND status != 'purged'",
      )
      .bind(userId, to)
      .all<{ name: string }>(),
    siblingNames(db, userId, to, ""),
  ]);
  const takenFiles = new Set(fileNames.results.map((r) => r.name.toLowerCase()));
  const statements: Statement[] = [];
  for (const f of fileRows) {
    const name = f.at === to ? f.name : suffixed(f.name, takenFiles);
    takenFiles.add(name.toLowerCase());
    statements.push(
      db
        .prepare(
          `UPDATE library_file SET folder_id = ?3, name = ?4 WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL AND ${PARENT_LIVE}`,
        )
        .bind(userId, f.id, to, name),
    );
  }
  for (const f of folderRows) {
    const name = f.at === to ? f.name : numbered(f.name, folderNames);
    folderNames.add(name.toLowerCase());
    // The UPDATE repeats the checks above (target live, outside the subtree, within the depth), for a race between moves.
    statements.push(
      db
        .prepare(
          `UPDATE library_folder SET parent_id = ?3, name = ?4, updated_at = ?5 WHERE user_id = ?1 AND id = ?2
             AND trashed_at IS NULL AND ${PARENT_LIVE}
             AND (?3 IS NULL OR (?3 NOT IN (${BELOW_2}) AND (${DEPTH_3}) + (${HEIGHT_2}) <= ?6))`,
        )
        .bind(userId, f.id, to, name, now, depthMax),
    );
  }
  // Each statement moves one row: one that moved nothing means the checks failed under a race, and the move is refused.
  if (statements.length === 0) return "ok";
  const done = await db.batch(statements);
  return done.every((r) => r.meta.changes === 1) ? "ok" : "bad_request";
}

/**
 * Folders into the trash with everything inside, due `trashDays` on. Files lose their Up Next tick (a presenter must not
 * be handed a file the owner cannot see); the files and folders already in the trash keep their own clock. The named
 * files go with them: all of it is one batch after the checks, so an id that is not the owner's, or not live, refuses
 * the whole call and changes nothing.
 */
export async function trashItems(
  db: BatchDb,
  userId: string,
  items: { files: readonly string[]; folders: readonly string[] },
  now: number,
  trashDays: number,
): Promise<FolderChange> {
  const unique = [...new Set(items.folders)];
  const files = [...new Set(items.files)];
  const [folderRows, fileRows] = await Promise.all([
    among<{ id: string }>(
      db,
      userId,
      unique,
      "SELECT id FROM library_folder WHERE user_id = ?1 AND trashed_at IS NULL",
    ),
    among<{ id: string }>(db, userId, files, "SELECT id FROM library_file WHERE user_id = ?1 AND trashed_at IS NULL"),
  ]);
  if (folderRows.length !== unique.length || fileRows.length !== files.length) return "not_found";
  const due = now + trashDays * DAY_MS;
  // Folders first: a named file inside a named folder goes with the folder, and comes back with it.
  await db.batch([
    ...unique.flatMap((id) => [
      db
        .prepare(
          `UPDATE library_file SET trashed_at = ?3, purge_after = ?4, trashed_via = ?2, selected_at = NULL
           WHERE user_id = ?1 AND trashed_at IS NULL AND folder_id IN (${BELOW_2})`,
        )
        .bind(userId, id, now, due),
      db
        .prepare(
          `UPDATE library_folder SET trashed_at = ?3, purge_after = ?4, trashed_via = CASE WHEN id = ?2 THEN NULL ELSE ?2 END
           WHERE user_id = ?1 AND trashed_at IS NULL AND id IN (${BELOW_2})`,
        )
        .bind(userId, id, now, due),
    ]),
    ...files.map((id) => trashStatement(db, userId, id, now, trashDays)),
  ]);
  return "ok";
}

/**
 * Trashed folders back with their subtree, while each is more than the margin from due. A folder whose parent is gone or
 * itself trashed comes back to the root; a name taken meanwhile is numbered. The named files come back in the same batch,
 * after the same all-or-nothing checks as `trashItems`.
 */
export async function restoreItems(
  db: BatchDb,
  userId: string,
  items: { files: readonly string[]; folders: readonly string[] },
  now: number,
): Promise<FolderChange> {
  const unique = [...new Set(items.folders)];
  const files = [...new Set(items.files)];
  const due = `purge_after > ${Math.trunc(now + RESTORE_MARGIN_MS)}`;
  const [results, fileRows] = await Promise.all([
    among<{ id: string; parentId: string | null; name: string }>(
      db,
      userId,
      unique,
      `SELECT id, parent_id AS parentId, name FROM library_folder WHERE user_id = ?1 AND trashed_at IS NOT NULL AND trashed_via IS NULL AND ${due}`,
    ),
    among<{ id: string }>(
      db,
      userId,
      files,
      `SELECT id FROM library_file WHERE user_id = ?1 AND trashed_at IS NOT NULL AND trashed_via IS NULL AND ${due}`,
    ),
  ]);
  if (results.length !== unique.length || fileRows.length !== files.length) return "not_found";
  const statements: Statement[] = [];
  for (const f of results) {
    const parent = f.parentId !== null && (await liveFolder(db, userId, f.parentId)) ? f.parentId : null;
    const name = numbered(f.name, await siblingNames(db, userId, parent, f.id));
    statements.push(
      db
        .prepare(
          "UPDATE library_file SET trashed_at = NULL, purge_after = NULL, trashed_via = NULL WHERE user_id = ?1 AND trashed_via = ?2 AND purge_after > ?3",
        )
        .bind(userId, f.id, now + RESTORE_MARGIN_MS),
      // Due folders stay put, as their files do: a folder that came back over files going away would list empty.
      db
        .prepare(
          "UPDATE library_folder SET trashed_at = NULL, purge_after = NULL, trashed_via = NULL WHERE user_id = ?1 AND (id = ?2 OR trashed_via = ?2) AND purge_after > ?3",
        )
        .bind(userId, f.id, now + RESTORE_MARGIN_MS),
      // The parent is read again here, in the batch: one trashed since the read above sends the folder to the root.
      db
        .prepare(
          `UPDATE library_folder SET name = ?4, parent_id = CASE WHEN EXISTS (
             SELECT 1 FROM library_folder g WHERE g.id = ?3 AND g.user_id = ?1 AND g.trashed_at IS NULL) THEN ?3 END
           WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL`,
        )
        .bind(userId, f.id, f.parentId, name),
    );
  }
  statements.push(...files.map((id) => restoreStatement(db, userId, id, now)));
  if (statements.length) await db.batch(statements);
  return "ok";
}

/** Delete Now and Empty Trash for folders: the named trashed folders, their subtrees and files become due at once. */
export async function makeFoldersDue(
  db: Db,
  userId: string,
  ids: readonly string[] | "all",
  now: number,
): Promise<number> {
  const gone = now - 1;
  if (ids === "all") {
    return (
      await db
        .prepare(
          "UPDATE library_folder SET purge_after = ?2 WHERE user_id = ?1 AND trashed_at IS NOT NULL AND purge_after > ?2",
        )
        .bind(userId, gone)
        .run()
    ).meta.changes;
  }
  if (ids.length === 0) return 0;
  const named = marks(3, ids.length);
  const files = await db
    .prepare(
      `UPDATE library_file SET purge_after = ?2 WHERE user_id = ?1 AND trashed_at IS NOT NULL AND purge_after > ?2 AND trashed_via IN (${named})`,
    )
    .bind(userId, gone, ...ids)
    .run();
  const folders = await db
    .prepare(
      `UPDATE library_folder SET purge_after = ?2 WHERE user_id = ?1 AND trashed_at IS NOT NULL AND purge_after > ?2
         AND (id IN (${named}) OR trashed_via IN (${named}))`,
    )
    .bind(userId, gone, ...ids)
    .run();
  return files.meta.changes + folders.meta.changes;
}

/**
 * The purge's last step: due folders that hold nothing, no file row (the file purge goes first and deletes its rows) and no
 * folder. Leaves go first and a parent that became one goes in the next round, so a row is never deleted under a child
 * that still points at it. Suspended and purging owners keep their folders, as they keep their files.
 */
export async function dropDueFolders(db: Db, now: number, userId?: string): Promise<void> {
  const leaves = db.prepare(
    `DELETE FROM library_folder WHERE purge_after IS NOT NULL AND purge_after <= ?1 ${userId === undefined ? "" : "AND user_id = ?2"}
       AND user_id IN (SELECT id FROM app_user WHERE suspended_at IS NULL AND status != 'purging')
       AND NOT EXISTS (SELECT 1 FROM library_file f WHERE f.folder_id = library_folder.id)
       AND NOT EXISTS (SELECT 1 FROM library_folder c WHERE c.parent_id = library_folder.id)`,
  );
  // The depth cap is at most 32 (config), so a tree is gone in that many rounds.
  for (let round = 0; round < MAX_DEPTH; round++) {
    if ((await leaves.bind(now, ...(userId === undefined ? [] : [userId])).run()).meta.changes === 0) return;
  }
}
