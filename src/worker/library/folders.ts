// Library folders (seam: library): an adjacency list per user, root = NULL parent. Like store.ts every statement names the
// owner in its WHERE (LIB-01), so a foreign id is the same "not found" as an unknown one. A move refuses a target inside
// the moved folder's own subtree with a recursive CTE, and the UPDATE repeats that test, so two racing moves cannot form
// a loop. A trashed folder stamps its whole subtree in one batch (`trashed_via` names the top folder), and a restore
// reads that mark, so the subtree comes back in one step.
import { DAY_MS } from "../../../public/js/shared/units.js";
import type { BatchDb, Db, Statement } from "../auth/db.ts";
import { newRef } from "../ids.ts";
import {
  makeLinksDue,
  moveLinkStatement,
  replaceLinkStatement,
  restoreLinkStatement,
  trashLinkStatement,
} from "./link-store.ts";
import { folderName, natural, numbered, suffixed } from "./names.ts";
import {
  among,
  countedFile,
  makeDue,
  marks,
  PARENT_LIVE,
  RESTORE_MARGIN_MS,
  restoreStatement,
  trashStatement,
} from "./store.ts";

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
export const subtreeOf = (seed: string): string =>
  `WITH RECURSIVE sub(id, d) AS (${seed} UNION ALL SELECT c.id, sub.d + 1 FROM library_folder c JOIN sub ON c.parent_id = sub.id WHERE c.user_id = ?1)`;
const BELOW_2 = `${subtreeOf("SELECT ?2, 1")} SELECT id FROM sub`;
/** The levels ?2's subtree takes, and the levels from the root down to ?3. */
const HEIGHT_2 = `${subtreeOf("SELECT ?2, 1")} SELECT COALESCE(MAX(d), 0) FROM sub`;
const DEPTH_3 = `WITH RECURSIVE up(id, parent_id, d) AS (
  SELECT id, parent_id, 1 FROM library_folder WHERE id = ?3 AND user_id = ?1
  UNION ALL SELECT p.id, p.parent_id, up.d + 1 FROM library_folder p JOIN up ON p.id = up.parent_id WHERE p.user_id = ?1)
  SELECT COALESCE(MAX(d), 0) FROM up`;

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
            AND ${trash ? "c.trashed_via = f.id" : "c.parent_id = f.id AND c.trashed_at IS NULL"})
         + (SELECT count(*) FROM library_link k WHERE k.user_id = f.user_id
            AND ${trash ? "k.trashed_via = f.id" : "k.folder_id = f.id AND k.trashed_at IS NULL"}) AS items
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

/** A new folder from a typed name (judged by `folderName`), placed as `insertFolder` does. */
export async function createFolder(
  db: Db,
  userId: string,
  raw: string,
  parentId: string | null,
  now: number,
  caps: { depth: number; max: number },
): Promise<{ change: FolderChange; id?: string }> {
  const wanted = folderName(raw);
  return wanted === null ? { change: "bad_request" } : insertFolder(db, userId, wanted, parentId, now, caps);
}

/** A new folder named as `numbered` makes it unique among its siblings; the caps are the owner's depth and count. */
export async function insertFolder(
  db: Db,
  userId: string,
  wanted: string,
  parentId: string | null,
  now: number,
  caps: { depth: number; max: number },
): Promise<{ change: FolderChange; id?: string }> {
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

/** What to do with a name the destination already holds. `merge` joins a folder into the folder of that name. */
export const CLASHES = ["keep_both", "replace", "merge"] as const;
export type Clash = (typeof CLASHES)[number];

/** The rows of `ids`, in the caller's order; each id with no row goes to `refused` as `not_found`. */
function named<T extends { id: string }>(ids: readonly string[], rows: readonly T[], refused: Batch["refused"]): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of ids) if (!byId.has(id)) refused.push({ id, code: "not_found" });
  return ids.flatMap((id) => byId.get(id) ?? []);
}

type Held = { id: string; name: string };

/**
 * Who holds each name at a destination (lower-cased), and the names this call has handed out since. A name a call took
 * itself is never replaced or merged: its second claimant is numbered.
 */
function placing(held: readonly Held[], mode: Clash) {
  const holders = new Map<string, string[]>();
  for (const h of held) holders.set(h.name.toLowerCase(), [...(holders.get(h.name.toLowerCase()) ?? []), h.id]);
  const taken = new Set<string>();
  return (
    name: string,
    free: (name: string, taken: ReadonlySet<string>) => string,
  ): { name: string; replaced: string[]; into?: string | undefined } => {
    const key = name.toLowerCase();
    const holder = taken.has(key) ? undefined : holders.get(key);
    if (holder && mode !== "keep_both") {
      taken.add(key);
      return mode === "replace" ? { name, replaced: holder } : { name, replaced: [], into: holder[0] };
    }
    const next = free(name, new Set([...holders.keys(), ...taken]));
    taken.add(next.toLowerCase());
    return { name: next, replaced: [] };
  };
}

const moveFile = (db: Db, userId: string, id: string, to: string | null, name: string): Statement =>
  db
    .prepare(
      `UPDATE library_file SET folder_id = ?3, name = ?4 WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL AND ${PARENT_LIVE}`,
    )
    .bind(userId, id, to, name);

/** The UPDATE repeats the checks a move needs (target live, outside the subtree, within the depth), for a race between moves. */
const moveFolder = (
  db: Db,
  userId: string,
  id: string,
  to: string | null,
  name: string,
  now: number,
  depthMax: number,
) =>
  db
    .prepare(
      `UPDATE library_folder SET parent_id = ?3, name = ?4, updated_at = ?5 WHERE user_id = ?1 AND id = ?2
         AND trashed_at IS NULL AND ${PARENT_LIVE}
         AND (?3 IS NULL OR (?3 NOT IN (${BELOW_2}) AND (${DEPTH_3}) + (${HEIGHT_2}) <= ?6))`,
    )
    .bind(userId, id, to, name, now, depthMax);

/** Whether `to` is the folder or lies in its subtree: a move there would make a loop. */
async function isInside(db: Db, userId: string, folder: string, to: string): Promise<boolean> {
  const row = await db
    .prepare(`${subtreeOf("SELECT ?2, 1")} SELECT 1 AS n FROM sub WHERE id = ?3`)
    .bind(userId, folder, to)
    .first();
  return row !== null;
}

/** Trashes a replaced file, only if it is still in the folder and the file that replaced it landed there. */
export const replaceFile = (
  db: Db,
  userId: string,
  id: string,
  by: string,
  to: string | null,
  now: number,
  due: number,
) =>
  db
    .prepare(
      `UPDATE library_file SET trashed_at = ?3, purge_after = ?4 WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL AND folder_id IS ?6
         AND EXISTS (SELECT 1 FROM library_file m WHERE m.user_id = ?1 AND m.id = ?5 AND m.folder_id IS ?6 AND m.trashed_at IS NULL)`,
    )
    .bind(userId, id, now, due, by, to);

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
  const landed = `(?5 IS NULL OR ((EXISTS (SELECT 1 FROM library_folder m WHERE m.user_id = ?1 AND m.id = ?5 AND m.parent_id IS ?6 AND m.trashed_at IS NULL))
    AND (EXISTS (SELECT 1 FROM library_folder h WHERE h.user_id = ?1 AND h.id = ?2 AND h.parent_id IS ?6 AND h.trashed_at IS NULL))))
    AND NOT (?7 IS NOT NULL AND ${GROWN})`;
  const binds = [userId, id, now, due, by?.id ?? null, by?.parent ?? null, within];
  return [
    db
      .prepare(
        `UPDATE library_file SET trashed_at = ?3, purge_after = ?4, trashed_via = ?2, selected_at = NULL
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
 * `from`'s contents into `into`, then `from` goes: files keep both on a name clash, a folder of the same name is merged
 * in turn, and what the trash holds of `from` follows (so a restore lands in `into`). Each step lands on its own: a
 * refusal part-way (a depth the move would break) leaves what moved and `from` standing, and answers false.
 */
async function mergeInto(db: BatchDb, userId: string, from: string, into: string, now: number, depthMax: number) {
  const live = (
    table: "library_file" | "library_folder" | "library_link",
    col: "folder_id" | "parent_id",
    at: string,
  ) =>
    db
      .prepare(
        `SELECT id, name FROM ${table} WHERE user_id = ?1 AND ${col} = ?2 AND trashed_at IS NULL${table === "library_file" ? " AND status != 'purged'" : ""}`,
      )
      .bind(userId, at)
      .all<Held>();
  const [files, kids, heldFiles, heldFolders, links, heldLinks] = await Promise.all([
    live("library_file", "folder_id", from),
    live("library_folder", "parent_id", from),
    live("library_file", "folder_id", into),
    live("library_folder", "parent_id", into),
    live("library_link", "folder_id", from),
    live("library_link", "folder_id", into),
  ]);
  const fileSlot = placing(heldFiles.results, "keep_both");
  const linkSlot = placing(heldLinks.results, "keep_both");
  const statements = [
    ...files.results.map((f) => moveFile(db, userId, f.id, into, fileSlot(f.name, suffixed).name)),
    ...links.results.map((l) => moveLinkStatement(db, userId, l.id, into, linkSlot(l.name, numbered).name)),
    db.prepare("UPDATE library_file SET folder_id = ?3 WHERE user_id = ?1 AND folder_id = ?2").bind(userId, from, into),
    db.prepare("UPDATE library_link SET folder_id = ?3 WHERE user_id = ?1 AND folder_id = ?2").bind(userId, from, into),
    db
      .prepare(
        "UPDATE library_folder SET parent_id = ?3 WHERE user_id = ?1 AND parent_id = ?2 AND trashed_at IS NOT NULL",
      )
      .bind(userId, from, into),
  ];
  await db.batch(statements);
  const folderSlot = placing(heldFolders.results, "merge");
  for (const kid of kids.results) {
    const slot = folderSlot(kid.name, numbered);
    const landed = slot.into
      ? await mergeInto(db, userId, kid.id, slot.into, now, depthMax)
      : (await moveFolder(db, userId, kid.id, into, slot.name, now, depthMax).run()).meta.changes === 1;
    if (!landed) return false;
  }
  const gone = await db
    .prepare(
      `DELETE FROM library_folder WHERE user_id = ?1 AND id = ?2
         AND NOT EXISTS (SELECT 1 FROM library_file WHERE folder_id = ?2)
         AND NOT EXISTS (SELECT 1 FROM library_link WHERE folder_id = ?2)
         AND NOT EXISTS (SELECT 1 FROM library_folder WHERE parent_id = ?2)`,
    )
    .bind(userId, from)
    .run();
  return gone.meta.changes === 1;
}

/**
 * Files and folders into `to` (null: the root); each id is judged alone. A foreign or trashed id is `not_found`; a
 * folder into itself or its own subtree, past the depth `caps.depth`, or onto a target that went meanwhile, is
 * `bad_request`. A name the destination holds is `onClash`: keep both numbers the newcomer, replace moves the holder to
 * the trash (due `caps.trashDays` on; undoable; `replaced` names the ones trashed) once the newcomer has landed, and merge joins a folder into the folder of
 * its name (a file clash under merge keeps both).
 */
export async function moveItems(
  db: BatchDb,
  userId: string,
  items: { files: readonly string[]; folders: readonly string[]; links: readonly string[]; to: string | null },
  now: number,
  caps: { depth: number; trashDays: number },
  onClash: Clash,
): Promise<Batch & { replaced: string[] }> {
  const files = [...new Set(items.files)];
  const folders = [...new Set(items.folders)];
  const links = [...new Set(items.links)];
  const { to } = items;
  const refused: Batch["refused"] = [];
  const target = to === null ? [] : await pathOf(db, userId, to);
  if (to !== null && target.length === 0) {
    return {
      done: [],
      refused: [...files, ...folders, ...links].map((id) => ({ id, code: "not_found" })),
      replaced: [],
    };
  }
  type At = Held & { at: string | null };
  const [fileRows, folderRows, heldFiles, heldFolders, linkRows, heldLinks] = await Promise.all([
    among<At>(
      db,
      userId,
      files,
      "SELECT id, name, folder_id AS at FROM library_file WHERE user_id = ?1 AND trashed_at IS NULL AND status != 'purged'",
    ),
    among<At>(
      db,
      userId,
      folders,
      "SELECT id, name, parent_id AS at FROM library_folder WHERE user_id = ?1 AND trashed_at IS NULL",
    ),
    db
      .prepare(
        "SELECT id, name FROM library_file WHERE user_id = ?1 AND folder_id IS ?2 AND trashed_at IS NULL AND status != 'purged'",
      )
      .bind(userId, to)
      .all<Held>(),
    db
      .prepare("SELECT id, name FROM library_folder WHERE user_id = ?1 AND parent_id IS ?2 AND trashed_at IS NULL")
      .bind(userId, to)
      .all<Held>(),
    among<At>(
      db,
      userId,
      links,
      "SELECT id, name, folder_id AS at FROM library_link WHERE user_id = ?1 AND trashed_at IS NULL",
    ),
    db
      .prepare("SELECT id, name FROM library_link WHERE user_id = ?1 AND folder_id IS ?2 AND trashed_at IS NULL")
      .bind(userId, to)
      .all<Held>(),
  ]);
  const done: string[] = [];
  const statements: Statement[] = [];
  const landing: { id: string; at: number }[] = [];
  const merging: { id: string; into: string }[] = [];
  /** The holders a Replace sends to the trash, each judged by the statement that does it. */
  const replacing: { id: string; at: number }[] = [];
  const due = now + caps.trashDays * DAY_MS;
  const fileSlot = placing(heldFiles.results, onClash === "replace" ? "replace" : "keep_both");
  for (const f of named(files, fileRows, refused)) {
    if (f.at === to) {
      done.push(f.id);
      continue;
    }
    const slot = fileSlot(f.name, suffixed);
    landing.push({ id: f.id, at: statements.push(moveFile(db, userId, f.id, to, slot.name)) - 1 });
    for (const old of slot.replaced)
      replacing.push({ id: old, at: statements.push(replaceFile(db, userId, old, f.id, to, now, due)) - 1 });
  }
  const linkSlot = placing(heldLinks.results, onClash === "replace" ? "replace" : "keep_both");
  for (const l of named(links, linkRows, refused)) {
    if (l.at === to) {
      done.push(l.id);
      continue;
    }
    const slot = linkSlot(l.name, numbered);
    landing.push({ id: l.id, at: statements.push(moveLinkStatement(db, userId, l.id, to, slot.name)) - 1 });
    for (const old of slot.replaced)
      replacing.push({ id: old, at: statements.push(replaceLinkStatement(db, userId, old, l.id, to, now, due)) - 1 });
  }
  const folderSlot = placing(heldFolders.results, onClash);
  for (const f of named(folders, folderRows, refused)) {
    if (f.at === to) {
      done.push(f.id);
      continue;
    }
    const slot = folderSlot(f.name, numbered);
    if (slot.into) {
      merging.push({ id: f.id, into: slot.into });
      continue;
    }
    landing.push({ id: f.id, at: statements.push(moveFolder(db, userId, f.id, to, slot.name, now, caps.depth)) - 1 });
    for (const old of slot.replaced) {
      // The last statement trashes the holder's own row.
      const trash = trashFolder(db, userId, old, now, due, { id: f.id, parent: to });
      replacing.push({ id: old, at: statements.push(...trash) - 1 });
    }
  }
  const results = statements.length ? await db.batch(statements) : [];
  for (const { id, at } of landing) {
    if (results[at]?.meta.changes === 1) done.push(id);
    else refused.push({ id, code: "bad_request" });
  }
  for (const { id, into } of merging) {
    const fits = to === null || !(await isInside(db, userId, id, to));
    if (fits && (await mergeInto(db, userId, id, into, now, caps.depth))) done.push(id);
    else refused.push({ id, code: "bad_request" });
  }
  const replaced = replacing.filter(({ at }) => (results[at]?.meta.changes ?? 0) > 0).map(({ id }) => id);
  return { done, refused, replaced };
}

/**
 * Files and folders into the trash with everything inside, due `trashDays` on. Files lose their Up Next tick (a presenter
 * must not be handed a file the owner cannot see); the files and folders already in the trash keep their own clock.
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
  const [folderRows, fileRows, linkRows] = await Promise.all([
    among<{ id: string }>(
      db,
      userId,
      unique,
      "SELECT id FROM library_folder WHERE user_id = ?1 AND trashed_at IS NULL",
    ),
    among<{ id: string }>(db, userId, files, "SELECT id FROM library_file WHERE user_id = ?1 AND trashed_at IS NULL"),
    among<{ id: string }>(db, userId, links, "SELECT id FROM library_link WHERE user_id = ?1 AND trashed_at IS NULL"),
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
  const results = statements.length ? await db.batch(statements) : [];
  // Not `changes === 0`: a folder a named ancestor already trashed changes nothing and is done.
  const changed = new Set(
    checks
      .filter(({ at }) => (results[at]?.results?.[0] as { grown?: number } | undefined)?.grown === 1)
      .map((c) => c.id),
  );
  for (const id of changed) refused.push({ id, code: "folder_changed" });
  return { done: taken.filter((id) => !changed.has(id)), refused };
}

/**
 * Trashed folders and files back, while each is more than the margin from due. A folder whose parent is gone or itself
 * trashed comes back to the root; a name taken meanwhile is numbered. Each id is judged alone, as in `trashItems`.
 * `within`: the ids the batch itself brought back under the folders (the answer's own, for the Undo's LIB-12 check).
 */
export async function restoreItems(
  db: BatchDb,
  userId: string,
  items: { files: readonly string[]; folders: readonly string[]; links: readonly string[] },
  now: number,
): Promise<Batch & { within: string[] }> {
  const unique = [...new Set(items.folders)];
  const files = [...new Set(items.files)];
  const links = [...new Set(items.links)];
  const refused: Batch["refused"] = [];
  const due = `purge_after > ${Math.trunc(now + RESTORE_MARGIN_MS)}`;
  const [folderRows, fileRows, linkRows] = await Promise.all([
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
    among<{ id: string }>(
      db,
      userId,
      links,
      `SELECT id FROM library_link WHERE user_id = ?1 AND trashed_at IS NOT NULL AND trashed_via IS NULL AND ${due}`,
    ),
  ]);
  const [foldersDone, filesDone, linksDone] = [
    named(unique, folderRows, refused),
    named(files, fileRows, refused),
    named(links, linkRows, refused),
  ];
  const statements: Statement[] = [];
  /** The statements that bring back what was under a folder: their RETURNING rows are `within`. */
  const under: number[] = [];
  for (const f of foldersDone) {
    under.push(statements.length, statements.length + 1, statements.length + 2);
    const parent = f.parentId !== null && (await liveFolder(db, userId, f.parentId)) ? f.parentId : null;
    const name = numbered(f.name, await siblingNames(db, userId, parent, f.id));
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
  statements.push(...filesDone.map((f) => restoreStatement(db, userId, f.id, now)));
  statements.push(...linksDone.map((l) => restoreLinkStatement(db, userId, l.id, now)));
  const results = statements.length ? await db.batch(statements) : [];
  const roots = new Set(unique);
  const within = under
    .flatMap((at) => (results[at]?.results ?? []) as { id: string }[])
    .map((r) => r.id)
    .filter((id) => !roots.has(id));
  return { done: [...foldersDone, ...filesDone, ...linksDone].map((r) => r.id), refused, within };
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
  const [fileRows, folderRows, linkRows] = await Promise.all([
    among<{ id: string }>(
      db,
      userId,
      items.files,
      "SELECT id FROM library_file WHERE user_id = ?1 AND trashed_at IS NOT NULL AND status != 'purged'",
    ),
    among<{ id: string }>(
      db,
      userId,
      items.folders,
      "SELECT id FROM library_folder WHERE user_id = ?1 AND trashed_at IS NOT NULL",
    ),
    among<{ id: string }>(
      db,
      userId,
      items.links,
      "SELECT id FROM library_link WHERE user_id = ?1 AND trashed_at IS NOT NULL",
    ),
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
  const links = await db
    .prepare(
      `UPDATE library_link SET purge_after = ?2 WHERE user_id = ?1 AND trashed_at IS NOT NULL AND purge_after > ?2 AND trashed_via IN (${named})`,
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
  return files.meta.changes + links.meta.changes + folders.meta.changes;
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
