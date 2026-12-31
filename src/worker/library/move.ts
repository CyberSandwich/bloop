// Moves of files, links and folders into a folder or to the top of a space (seam: library), with what a name the place
// already holds comes to. As in folders.ts every statement names the owner (LIB-01), and the UPDATE repeats what a move
// needs, so two racing moves cannot form a loop.
import { DAY_MS } from "../../../public/js/shared/units.js";
import type { CLASHES } from "../../shared/contract/values.ts";
import type { BatchDb, Db, Statement } from "../auth/db.ts";
import { followLibrary, touchDraft } from "../public/follow.ts";
import { type Batch, liveFolder, named } from "./folders.ts";
import { moveLinkStatement } from "./link-store.ts";
import { numbered, suffixed } from "./names.ts";
import { atPlace, BELOW_2, listed, replaceIn, type Space, spaceAt, spaceBelow, subtreeOf } from "./place.ts";
import { among, NAME_HELD, PARENT_LIVE } from "./store.ts";
import { trashFolder } from "./trash.ts";

/** The levels ?2's subtree takes, and the levels from the root down to ?3. */
const HEIGHT_2 = `${subtreeOf("SELECT ?2, 1")} SELECT COALESCE(MAX(d), 0) FROM sub`;
const DEPTH_3 = `WITH RECURSIVE up(id, parent_id, d) AS (
  SELECT id, parent_id, 1 FROM library_folder WHERE id = ?3 AND user_id = ?1
  UNION ALL SELECT p.id, p.parent_id, up.d + 1 FROM library_folder p JOIN up ON p.id = up.parent_id WHERE p.user_id = ?1)
  SELECT COALESCE(MAX(d), 0) FROM up`;

/** What to do with a name the destination already holds. `merge` joins a folder into the folder of that name. */
export type Clash = (typeof CLASHES)[number];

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

const moveFile = (db: Db, userId: string, id: string, to: string | null, space: Space, name: string): Statement =>
  db
    .prepare(
      `UPDATE library_file SET space = ${spaceAt(3, 5)}, folder_id = ?3, name = ?4
       WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL AND ${PARENT_LIVE}`,
    )
    .bind(userId, id, to, name, space);

/** The UPDATE repeats the checks a move needs (target live, outside the subtree, within the depth), for a race between moves. */
const moveFolder = (
  db: Db,
  userId: string,
  id: string,
  to: string | null,
  space: Space,
  name: string,
  now: number,
  depthMax: number,
) =>
  db
    .prepare(
      `UPDATE library_folder SET space = ${spaceAt(3, 7)}, parent_id = ?3, name = ?4, updated_at = ?5
       WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL AND ${PARENT_LIVE}
         AND (?3 IS NULL OR (?3 NOT IN (${BELOW_2}) AND (${DEPTH_3}) + (${HEIGHT_2}) <= ?6))`,
    )
    .bind(userId, id, to, name, now, depthMax, space);

/** Whether `to` is the folder or lies in its subtree: a move there would make a loop. */
async function isInside(db: Db, userId: string, folder: string, to: string): Promise<boolean> {
  const row = await db
    .prepare(`${subtreeOf("SELECT ?2, 1")} SELECT 1 AS n FROM sub WHERE id = ?3`)
    .bind(userId, folder, to)
    .first();
  return row !== null;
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
        `SELECT id, name FROM ${table} WHERE user_id = ?1 AND ${col} = ?2 AND trashed_at IS NULL AND ${listed()}${table === "library_file" ? ` AND ${NAME_HELD}` : ""}`,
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
  const draft = touchDraft(db, userId, now, [from, into]);
  await db.batch([
    draft,
    // `into` gives its own space: null only fills the place of a top's.
    ...files.results.map((f) => moveFile(db, userId, f.id, into, null, fileSlot(f.name, suffixed).name)),
    ...links.results.map((l) => moveLinkStatement(db, userId, l.id, into, null, linkSlot(l.name, numbered).name)),
    db.prepare("UPDATE library_file SET folder_id = ?3 WHERE user_id = ?1 AND folder_id = ?2").bind(userId, from, into),
    db.prepare("UPDATE library_link SET folder_id = ?3 WHERE user_id = ?1 AND folder_id = ?2").bind(userId, from, into),
    db
      .prepare(
        "UPDATE library_folder SET parent_id = ?3 WHERE user_id = ?1 AND parent_id = ?2 AND trashed_at IS NOT NULL",
      )
      .bind(userId, from, into),
    ...spaceBelow(db, userId, into),
    ...followLibrary(db, userId, now),
  ]);
  const folderSlot = placing(heldFolders.results, "merge");
  for (const kid of kids.results) {
    const slot = folderSlot(kid.name, numbered);
    if (slot.into) {
      if (!(await mergeInto(db, userId, kid.id, slot.into, now, depthMax))) return false;
      continue;
    }
    const [landed] = await db.batch([
      moveFolder(db, userId, kid.id, into, null, slot.name, now, depthMax),
      ...spaceBelow(db, userId, kid.id),
      ...followLibrary(db, userId, now),
      draft,
    ]);
    if (landed?.meta.changes !== 1) return false;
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
 * Files, links and folders into `to` (null: the top of `space`), a folder with all it holds; each id is judged alone. A
 * foreign or trashed id is `not_found`; a folder into itself or its own subtree, past the depth `caps.depth`, or onto a
 * target that went meanwhile, is `bad_request`. A name the destination holds is `onClash`: keep both numbers the newcomer,
 * replace moves the holder to the trash (due `caps.trashDays` on; undoable; `replaced` names the ones that went, and
 * place.ts what becomes of one on the page) once the newcomer has landed, and merge joins a folder into the folder of its
 * name (a file clash under merge keeps both).
 */
export async function moveItems(
  db: BatchDb,
  userId: string,
  items: {
    files: readonly string[];
    folders: readonly string[];
    links: readonly string[];
    to: string | null;
    space?: Space | undefined;
  },
  now: number,
  caps: { depth: number; trashDays: number },
  onClash: Clash,
): Promise<Batch & { replaced: string[] }> {
  const files = [...new Set(items.files)];
  const folders = [...new Set(items.folders)];
  const links = [...new Set(items.links)];
  const all = [...files, ...folders, ...links];
  const { to } = items;
  const refused: Batch["refused"] = [];
  const target = to === null ? null : await liveFolder(db, userId, to);
  if (to !== null && target === null) {
    return { done: [], refused: all.map((id) => ({ id, code: "not_found" })), replaced: [] };
  }
  const space = target ? target.space : (items.space ?? null);
  type At = Held & { at: string | null; space: Space };
  const moving = (table: "library_file" | "library_link" | "library_folder", ids: readonly string[]) =>
    among<At>(
      db,
      userId,
      ids,
      `SELECT id, name, ${table === "library_folder" ? "parent_id" : "folder_id"} AS at, space FROM ${table}
       WHERE user_id = ?1 AND trashed_at IS NULL AND ${listed()}${table === "library_file" ? " AND status != 'purged'" : ""}`,
    );
  const holding = async (table: "library_file" | "library_link" | "library_folder") => {
    const col = table === "library_folder" ? "parent_id" : "folder_id";
    const { results } = await db
      .prepare(
        `SELECT id, name FROM ${table} WHERE user_id = ?1 AND ${atPlace(col, 2, 3)} AND trashed_at IS NULL${table === "library_file" ? ` AND ${NAME_HELD}` : ""}`,
      )
      .bind(userId, to, space)
      .all<Held>();
    return results;
  };
  const [fileRows, folderRows, linkRows, heldFiles, heldFolders, heldLinks] = await Promise.all([
    moving("library_file", files),
    moving("library_folder", folders),
    moving("library_link", links),
    holding("library_file"),
    holding("library_folder"),
    holding("library_link"),
  ]);
  const done: string[] = [];
  const draft = touchDraft(db, userId, now, all);
  const statements: Statement[] = [draft];
  const landing: { id: string; at: number }[] = [];
  const merging: { id: string; into: string }[] = [];
  /** The holders a Replace takes from the list, each judged by the statements that do it. */
  const replacing: { id: string; at: number[] }[] = [];
  const due = now + caps.trashDays * DAY_MS;
  const isThere = (row: At) => row.at === to && row.space === space;
  const replace = (table: "library_file" | "library_link", id: string, by: string) => {
    const end = statements.push(...replaceIn(table, db, userId, { id, by, folder: to, now, due }));
    replacing.push({ id, at: [end - 2, end - 1] });
  };
  const fileSlot = placing(heldFiles, onClash === "replace" ? "replace" : "keep_both");
  for (const f of named(files, fileRows, refused)) {
    if (isThere(f)) {
      done.push(f.id);
      continue;
    }
    const slot = fileSlot(f.name, suffixed);
    landing.push({ id: f.id, at: statements.push(moveFile(db, userId, f.id, to, space, slot.name)) - 1 });
    for (const old of slot.replaced) replace("library_file", old, f.id);
  }
  const linkSlot = placing(heldLinks, onClash === "replace" ? "replace" : "keep_both");
  for (const l of named(links, linkRows, refused)) {
    if (isThere(l)) {
      done.push(l.id);
      continue;
    }
    const slot = linkSlot(l.name, numbered);
    landing.push({ id: l.id, at: statements.push(moveLinkStatement(db, userId, l.id, to, space, slot.name)) - 1 });
    for (const old of slot.replaced) replace("library_link", old, l.id);
  }
  const folderSlot = placing(heldFolders, onClash);
  for (const f of named(folders, folderRows, refused)) {
    if (isThere(f)) {
      done.push(f.id);
      continue;
    }
    const slot = folderSlot(f.name, numbered);
    if (slot.into) {
      merging.push({ id: f.id, into: slot.into });
      continue;
    }
    const move = moveFolder(db, userId, f.id, to, space, slot.name, now, caps.depth);
    landing.push({ id: f.id, at: statements.push(move) - 1 });
    statements.push(...spaceBelow(db, userId, f.id));
    for (const old of slot.replaced) {
      // The last statement trashes the holder's own row.
      const trash = trashFolder(db, userId, old, now, due, { id: f.id, parent: to });
      replacing.push({ id: old, at: [statements.push(...trash) - 1] });
    }
  }
  const results = landing.length ? await db.batch([...statements, ...followLibrary(db, userId, now), draft]) : [];
  for (const { id, at } of landing) {
    if (results[at]?.meta.changes === 1) done.push(id);
    else refused.push({ id, code: "bad_request" });
  }
  for (const { id, into } of merging) {
    const fits = to === null || !(await isInside(db, userId, id, to));
    if (fits && (await mergeInto(db, userId, id, into, now, caps.depth))) done.push(id);
    else refused.push({ id, code: "bad_request" });
  }
  const went = (at: number[]) => at.some((one) => (results[one]?.meta.changes ?? 0) > 0);
  return { done, refused, replaced: replacing.filter(({ at }) => went(at)).map(({ id }) => id) };
}
