// Files, links and folders into the trash, back out of it, and due at once (seam: library). A trashed folder stamps its
// whole subtree in one batch (`trashed_via` names the top folder), and a restore reads that mark, so the subtree comes
// back in one step. The bytes go by purge.ts.
import { DAY_MS } from "../../../public/js/shared/units.js";
import type { BatchDb, Db, Statement } from "../auth/db.ts";
import { followLibrary, showAgain, touchDraft } from "../public/follow.ts";
import { type Batch, liveFolder, named, siblingNames } from "./folders.ts";
import { restoreLinkStatement, trashLinkStatement } from "./link-store.ts";
import { natural, numbered } from "./names.ts";
import { BELOW_2, listed, type Space, unreplace } from "./place.ts";
import {
  among,
  countedFile,
  makeDue,
  makeLinksDue,
  marks,
  RESTORE_MARGIN_MS,
  restoreStatement,
  trashStatement,
} from "./store.ts";

/** The deepest a folder tree can be: the config's upper bound for LIBRARY_FOLDER_DEPTH. */
const MAX_DEPTH = 32;

export interface FolderWire {
  id: string;
  space: Space;
  name: string;
  /** The rows the trashed folder took with it. */
  items: number;
  purgeAfter?: number;
}

/** The trash's top folders. One that is due (Delete Now, or its time passed) is already going, so it is not listed. */
export async function trashFolders(db: Db, userId: string, now: number): Promise<FolderWire[]> {
  const { results } = await db
    .prepare(
      `SELECT f.id, f.space, f.name, f.purge_after AS purgeAfter,
         (SELECT count(*) FROM library_file x WHERE x.user_id = f.user_id AND ${countedFile("x.status")}
            AND x.trashed_at IS NOT NULL AND x.trashed_via = f.id AND ${listed("x.")})
         + (SELECT count(*) FROM library_folder c WHERE c.user_id = f.user_id AND c.trashed_via = f.id)
         + (SELECT count(*) FROM library_link k WHERE k.user_id = f.user_id AND k.trashed_via = f.id AND ${listed("k.")}) AS items
       FROM library_folder f
       WHERE f.user_id = ?1 AND f.trashed_at IS NOT NULL AND f.trashed_via IS NULL AND f.purge_after > ?2`,
    )
    .bind(userId, now)
    .all<Omit<FolderWire, "purgeAfter"> & { purgeAfter: number | null }>();
  // Natural order, like the page's name sort.
  return results
    .sort((a, b) => natural.compare(a.name, b.name) || (a.id < b.id ? -1 : 1))
    .map(({ purgeAfter, ...f }) => (purgeAfter !== null ? { ...f, purgeAfter } : f));
}

/**
 * ?2 holds a live row (file, link or folder) that is not in the JSON array ?7: what `trashFolder` would take that its
 * Undo's write did not put there (LIB-12). It reads the rows the UPDATEs trash, so it judges exactly those.
 */
const GROWN = `EXISTS (SELECT 1 FROM (
    SELECT id FROM library_file WHERE user_id = ?1 AND trashed_at IS NULL AND folder_id IN (${BELOW_2})
    UNION ALL SELECT id FROM library_link WHERE user_id = ?1 AND trashed_at IS NULL AND folder_id IN (${BELOW_2})
    UNION ALL SELECT id FROM library_folder WHERE user_id = ?1 AND trashed_at IS NULL AND id != ?2 AND id IN (${BELOW_2})
  ) WHERE id NOT IN (SELECT value FROM json_each(?7)))`;

/** Whether folder `id` holds a live row outside the JSON array `within`: read in the batch, before the folder's trash. */
const grownCheck = (db: Db, userId: string, id: string, within: string) =>
  db.prepare(`SELECT ${GROWN} AS grown`).bind(userId, id, null, null, null, null, within);

/**
 * A folder and everything in it into the trash. `by` holds it back unless that folder (a replacement) landed under
 * `parent` and this folder is still under it; null: no condition. `within` (a JSON array of ids): nothing is trashed
 * while the folder holds a live row outside it.
 */
export function trashFolder(
  db: Db,
  userId: string,
  id: string,
  now: number,
  due: number,
  by: { id: string; parent: string | null } | null = null,
  within: string | null = null,
): Statement[] {
  const landed = `(?5 IS NULL OR EXISTS (SELECT 1 FROM library_folder m JOIN library_folder h ON h.id = ?2 AND h.user_id = ?1
      WHERE m.user_id = ?1 AND m.id = ?5 AND m.parent_id IS ?6 AND h.parent_id IS ?6 AND m.space IS h.space
        AND m.trashed_at IS NULL AND h.trashed_at IS NULL))
    AND NOT (?7 IS NOT NULL AND ${GROWN})`;
  const binds = [userId, id, now, due, by?.id ?? null, by?.parent ?? null, within];
  return [
    db
      .prepare(
        `UPDATE library_file SET trashed_at = ?3, purge_after = ?4, trashed_via = ?2
         WHERE user_id = ?1 AND trashed_at IS NULL AND folder_id IN (${BELOW_2}) AND ${landed}`,
      )
      .bind(...binds),
    db
      .prepare(
        `UPDATE library_link SET trashed_at = ?3, purge_after = ?4, trashed_via = ?2
         WHERE user_id = ?1 AND trashed_at IS NULL AND folder_id IN (${BELOW_2}) AND ${landed}`,
      )
      .bind(...binds),
    db
      .prepare(
        `UPDATE library_folder SET trashed_at = ?3, purge_after = ?4, trashed_via = CASE WHEN id = ?2 THEN NULL ELSE ?2 END
         WHERE user_id = ?1 AND trashed_at IS NULL AND id IN (${BELOW_2}) AND ${landed}`,
      )
      .bind(...binds),
  ];
}

/**
 * Files and folders into the trash with everything inside, due `trashDays` on; the files and folders already in the trash
 * keep their own clock.
 * Each id is judged alone: one that is not the owner's, or not live, is `not_found` and the rest go in one batch.
 * `within` (an Undo's): a folder holding a live row that is neither in it nor named is refused `folder_changed`, in the
 * same batch that would trash it (LIB-12).
 */
export async function trashItems(
  db: BatchDb,
  userId: string,
  items: {
    files: readonly string[];
    folders: readonly string[];
    links: readonly string[];
    within?: readonly string[] | undefined;
  },
  now: number,
  trashDays: number,
): Promise<Batch> {
  const unique = [...new Set(items.folders)];
  const files = [...new Set(items.files)];
  const links = [...new Set(items.links)];
  const refused: Batch["refused"] = [];
  const live = (table: "library_folder" | "library_file" | "library_link", ids: readonly string[]) =>
    among<{ id: string }>(
      db,
      userId,
      ids,
      `SELECT id FROM ${table} WHERE user_id = ?1 AND trashed_at IS NULL AND ${listed()}`,
    );
  const [folderRows, fileRows, linkRows] = await Promise.all([
    live("library_folder", unique),
    live("library_file", files),
    live("library_link", links),
  ]);
  const [foldersDone, filesDone, linksDone] = [
    named(unique, folderRows, refused),
    named(files, fileRows, refused),
    named(links, linkRows, refused),
  ];
  const due = now + trashDays * DAY_MS;
  const taken = [...foldersDone, ...filesDone, ...linksDone].map((r) => r.id);
  const within = items.within ? JSON.stringify([...items.within, ...taken]) : null;
  // Folders first: a named file inside a named folder goes with the folder, and comes back with it.
  const statements: Statement[] = [];
  const checks: { id: string; at: number }[] = [];
  for (const f of foldersDone) {
    if (within !== null) checks.push({ id: f.id, at: statements.push(grownCheck(db, userId, f.id, within)) - 1 });
    statements.push(...trashFolder(db, userId, f.id, now, due, null, within));
  }
  statements.push(
    ...filesDone.map((f) => trashStatement(db, userId, f.id, now, trashDays)),
    ...linksDone.map((l) => trashLinkStatement(db, userId, l.id, now, trashDays)),
  );
  const results = statements.length
    ? await db.batch([...statements, touchDraft(db, userId, now, taken), ...followLibrary(db, userId, now)])
    : [];
  // Not `changes === 0`: a folder a named ancestor already trashed changes nothing and is done.
  const changed = new Set(
    checks
      .filter(({ at }) => (results[at]?.results?.[0] as { grown?: number } | undefined)?.grown === 1)
      .map((c) => c.id),
  );
  for (const id of changed) refused.push({ id, code: "folder_changed" });
  return { done: taken.filter((id) => !changed.has(id)), refused };
}

/** The files and links a trashed folder took with it, `id` being the folder's: read before a restore wipes the mark. */
const UNDER = `SELECT item FROM (SELECT user_id, trashed_via AS id, id AS item FROM library_file
  UNION ALL SELECT user_id, trashed_via, id FROM library_link) WHERE user_id = ?1`;

/**
 * Trashed folders and files back, while each is more than the margin from due. A folder whose parent is gone or itself
 * trashed comes back to the top of its space; a name taken meanwhile is numbered. Each id is judged alone, as in
 * `trashItems`. `within`: the ids the batch itself brought back under the folders (the answer's own, for the Undo's LIB-12
 * check). `undo`: it takes back what sent them there, so visitors have again what they had (`showAgain`). A file or link
 * that another took the place of on the page is not in the trash (place.ts `replaceIn`), and comes back all the same.
 */
export async function restoreItems(
  db: BatchDb,
  userId: string,
  items: {
    files: readonly string[];
    folders: readonly string[];
    links: readonly string[];
    undo?: true | undefined;
  },
  now: number,
): Promise<Batch & { within: string[] }> {
  const unique = [...new Set(items.folders)];
  const files = [...new Set(items.files)];
  const links = [...new Set(items.links)];
  const refused: Batch["refused"] = [];
  const inTrash = `trashed_at IS NOT NULL AND trashed_via IS NULL AND purge_after > ${Math.trunc(now + RESTORE_MARGIN_MS)}`;
  type Back = { id: string; space: string | null };
  const back = (table: "library_file" | "library_link", ids: readonly string[]) =>
    among<Back>(
      db,
      userId,
      ids,
      `SELECT id, space FROM ${table} WHERE user_id = ?1
         AND ((${inTrash} AND ${listed()}) OR (space = 'replaced' AND trashed_at IS NULL))`,
    );
  const [folderRows, fileRows, linkRows] = await Promise.all([
    among<{ id: string; parentId: string | null; space: Space; name: string }>(
      db,
      userId,
      unique,
      `SELECT id, parent_id AS parentId, space, name FROM library_folder WHERE user_id = ?1 AND ${inTrash}`,
    ),
    back("library_file", files),
    back("library_link", links),
  ]);
  const [foldersDone, filesDone, linksDone] = [
    named(unique, folderRows, refused),
    named(files, fileRows, refused),
    named(links, linkRows, refused),
  ];
  const done = [...foldersDone, ...filesDone, ...linksDone].map((r) => r.id);
  const roots = foldersDone.map((f) => f.id);
  const held = items.undo ? await among<{ item: string }>(db, userId, roots, UNDER) : [];
  const statements: Statement[] = [];
  /** The statements that bring back what was under a folder: their RETURNING rows are `within`. */
  const under: number[] = [];
  for (const f of foldersDone) {
    under.push(statements.length, statements.length + 1, statements.length + 2);
    const parent = f.parentId !== null && (await liveFolder(db, userId, f.parentId)) ? f.parentId : null;
    const name = numbered(f.name, await siblingNames(db, userId, parent, f.space, f.id));
    statements.push(
      db
        .prepare(
          "UPDATE library_file SET trashed_at = NULL, purge_after = NULL, trashed_via = NULL WHERE user_id = ?1 AND trashed_via = ?2 AND purge_after > ?3 RETURNING id",
        )
        .bind(userId, f.id, now + RESTORE_MARGIN_MS),
      db
        .prepare(
          "UPDATE library_link SET trashed_at = NULL, purge_after = NULL, trashed_via = NULL WHERE user_id = ?1 AND trashed_via = ?2 AND purge_after > ?3 RETURNING id",
        )
        .bind(userId, f.id, now + RESTORE_MARGIN_MS),
      // Due folders stay put, as their files do: a folder that came back over files going away would list empty.
      db
        .prepare(
          "UPDATE library_folder SET trashed_at = NULL, purge_after = NULL, trashed_via = NULL WHERE user_id = ?1 AND (id = ?2 OR trashed_via = ?2) AND purge_after > ?3 RETURNING id",
        )
        .bind(userId, f.id, now + RESTORE_MARGIN_MS),
      // The parent is the one it has now, in the batch, whose space it has too: one trashed since sends it to the top.
      db
        .prepare(
          `UPDATE library_folder SET name = ?3, parent_id = CASE WHEN EXISTS (
             SELECT 1 FROM library_folder g WHERE g.id = library_folder.parent_id AND g.trashed_at IS NULL) THEN parent_id END
           WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL`,
        )
        .bind(userId, f.id, name),
    );
  }
  const aside = (row: Back) => row.space === "replaced";
  statements.push(
    ...filesDone.map((f) =>
      aside(f) ? unreplace(db, userId, "library_file", f.id) : restoreStatement(db, userId, f.id, now),
    ),
    ...linksDone.map((l) =>
      aside(l) ? unreplace(db, userId, "library_link", l.id) : restoreLinkStatement(db, userId, l.id, now),
    ),
  );
  if (items.undo) statements.push(...showAgain(db, userId, now, [...done, ...held.map((r) => r.item)]));
  statements.push(...followLibrary(db, userId, now));
  const results = done.length ? await db.batch([...statements, touchDraft(db, userId, now, done)]) : [];
  const within = under
    .flatMap((at) => (results[at]?.results ?? []) as { id: string }[])
    .map((r) => r.id)
    .filter((id) => !roots.includes(id));
  return { done, refused, within };
}

/**
 * Delete Now for named trashed files and folders: each becomes due at once (closing its restore) and the purge alarm does
 * the rest. A row that is already due still counts as done, so a retry lands alike; an id that is not the owner's, or not
 * in the trash, is `not_found`. `due` is how many rows this call made due.
 */
export async function dueItems(
  db: Db,
  userId: string,
  items: { files: readonly string[]; folders: readonly string[]; links: readonly string[] },
  now: number,
): Promise<Batch & { due: number }> {
  const refused: Batch["refused"] = [];
  const trashed = (table: "library_folder" | "library_file" | "library_link", ids: readonly string[], kept = "") =>
    among<{ id: string }>(
      db,
      userId,
      ids,
      `SELECT id FROM ${table} WHERE user_id = ?1 AND trashed_at IS NOT NULL${kept}`,
    );
  const [fileRows, folderRows, linkRows] = await Promise.all([
    trashed("library_file", items.files, " AND status != 'purged'"),
    trashed("library_folder", items.folders),
    trashed("library_link", items.links),
  ]);
  const [filesDone, foldersDone, linksDone] = [
    named(items.files, fileRows, refused),
    named(items.folders, folderRows, refused),
    named(items.links, linkRows, refused),
  ];
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
  const due =
    (await makeDue(db, userId, ids(filesDone), now)) +
    (await makeFoldersDue(db, userId, ids(foldersDone), now)) +
    (await makeLinksDue(db, userId, ids(linksDone), now));
  return { done: [...ids(foldersDone), ...ids(filesDone), ...ids(linksDone)], refused, due };
}

/** Delete Now and Empty Trash for folders: the named trashed folders, their subtrees and files become due at once. */
export async function makeFoldersDue(
  db: Db,
  userId: string,
  ids: readonly string[] | "all",
  now: number,
): Promise<number> {
  const gone = now - 1;
  const trashed = "SET purge_after = ?2 WHERE user_id = ?1 AND trashed_at IS NOT NULL AND purge_after > ?2";
  if (ids === "all") {
    return (await db.prepare(`UPDATE library_folder ${trashed}`).bind(userId, gone).run()).meta.changes;
  }
  if (ids.length === 0) return 0;
  const those = marks(3, ids.length);
  let n = 0;
  for (const [table, which] of [
    ["library_file", `trashed_via IN (${those})`],
    ["library_link", `trashed_via IN (${those})`],
    ["library_folder", `(id IN (${those}) OR trashed_via IN (${those}))`],
  ]) {
    const done = await db
      .prepare(`UPDATE ${table} ${trashed} AND ${which}`)
      .bind(userId, gone, ...ids)
      .run();
    n += done.meta.changes;
  }
  return n;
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
       AND NOT EXISTS (SELECT 1 FROM library_link k WHERE k.folder_id = library_folder.id)
       AND NOT EXISTS (SELECT 1 FROM library_folder c WHERE c.parent_id = library_folder.id)`,
  );
  // The depth cap is at most 32 (config), so a tree is gone in that many rounds.
  for (let round = 0; round < MAX_DEPTH; round++) {
    if ((await leaves.bind(now, ...(userId === undefined ? [] : [userId])).run()).meta.changes === 0) return;
  }
}
