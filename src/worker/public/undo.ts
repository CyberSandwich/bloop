// Undo All: the draft is what was confirmed again, in one batch over the draft the owner saw (seam: public pages). What was
// confirmed comes back to its folder, under its name, from the trash or from the library; what is new on the page goes to the
// trash. What was deleted for good is gone, but for a folder, which is made again. A file that cannot be on the page for
// visitors stays where it lies, unless its folder is new and takes it along.
import type { PublicKind } from "../../shared/public/manifest.ts";
import type { BatchDb, Db } from "../auth/db.ts";
import { newRef } from "../ids.ts";
import { spaceHere } from "../library/place.ts";
import { RESTORE_MARGIN_MS } from "../library/store.ts";
import { type Draft, isNew, overDraft, readDraft, titleOf, trashPicture } from "./draft.ts";
import { setVisibility } from "./items.ts";
import { pictureIn, type Rows, sourceOf } from "./rows.ts";

interface Kept {
  id: string;
  name: string;
  ext: string | null;
}

/** The confirmed files and links that are still there to come back, wherever they lie. */
async function sourcesLeft(db: Db, userId: string, table: "file" | "link", ids: readonly string[], now: number) {
  const { results } = await db
    .prepare(
      `SELECT id, name, ${table === "file" ? "ext" : "NULL AS ext"} FROM library_${table}
       WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2)) AND space IS NOT 'picture'
         AND (trashed_at IS NULL OR purge_after > ?3)${table === "file" ? " AND status != 'purged'" : ""}`,
    )
    .bind(userId, JSON.stringify(ids), now + RESTORE_MARGIN_MS)
    .all<Kept>();
  return results;
}

/** Its name now, unless it was renamed since; the ending stays the file's own. */
function nameBack(source: Kept, title: string): string {
  if (titleOf(source) === title) return source.name;
  return `${title}${source.ext === null ? "" : (/\.[^.]+$/.exec(source.name)?.[0] ?? "")}`;
}

/** Each unconfirmed folder, with the topmost one above it that goes too: null for that one itself. */
function goingFolders(draft: Draft, stays: ReadonlySet<string>): Map<string, string | null> {
  const of = new Map(draft.folders.map((f) => [f.id, f]));
  const top = (id: string): string => {
    const above = of.get(id)?.parent ?? null;
    return above === null || stays.has(above) || !of.has(above) ? id : top(above);
  };
  return new Map(
    draft.folders.filter((f) => !stays.has(f.id)).map((f) => [f.id, top(f.id) === f.id ? null : top(f.id)]),
  );
}

/** False once the draft has moved on, and then nothing has changed. */
export async function undoDraft(
  db: BatchDb,
  rows: Rows,
  {
    userId,
    seen,
    kinds,
    now,
    due,
  }: { userId: string; seen: number; kinds: readonly PublicKind[]; now: number; due: number },
): Promise<boolean> {
  const draft = await readDraft(db, userId);
  if (draft.rev !== seen || rows.page.draft_rev !== seen) return false;
  const items = rows.items.filter((i) => i.role === "item");
  const [files, links] = await Promise.all([
    sourcesLeft(
      db,
      userId,
      "file",
      items.flatMap((i) => i.file_id ?? []),
      now,
    ),
    sourcesLeft(
      db,
      userId,
      "link",
      items.flatMap((i) => i.link_id ?? []),
      now,
    ),
  ]);

  // A folder in the trash or in the library may hold more than was confirmed: it stays there with that, and the page gets
  // a new one.
  const live = new Set(draft.folders.map((f) => f.id));
  const folderOf = new Map(
    rows.sections.map((s) => [s.id, s.folder_id !== null && live.has(s.folder_id) ? s.folder_id : newRef()]),
  );
  const nameOf = new Map(draft.folders.map((f) => [f.id, f.name]));
  const folders = rows.sections.map((s) => {
    const id = folderOf.get(s.id) as string;
    const name = nameOf.get(id);
    const same = name !== undefined && titleOf({ name, ext: null }) === s.title;
    return { section: s.id, id, name: same ? name : s.title, parent: folderOf.get(s.parent_id ?? "") ?? null };
  });
  const made = folders.filter((f) => !live.has(f.id));
  const stays = new Set(folders.map((f) => f.id));
  const going = goingFolders(draft, stays);
  const back = (sources: readonly Kept[]) => {
    const kept = new Map(sources.map((s) => [s.id, s]));
    return items.flatMap((i) => {
      const source = kept.get(sourceOf(i));
      if (!source) return [];
      return [{ id: source.id, name: nameBack(source, i.title), folder: folderOf.get(i.section_id ?? "") ?? null }];
    });
  };
  const [filesBack, linksBack] = [back(files), back(links)];
  const here = new Set([...filesBack, ...linksBack].map((s) => s.id));
  const away = (list: Draft["files"]) =>
    list
      .filter((s) => !here.has(s.id))
      .filter((s) => s.space === "replaced" || isNew(s, kinds) || (s.folder !== null && going.has(s.folder)))
      .map((s) => ({
        id: s.id,
        via: s.folder !== null && going.has(s.folder) ? (going.get(s.folder) ?? s.folder) : null,
      }));

  const on = (sql: string, ...more: unknown[]) => db.prepare(sql).bind(userId, ...more);
  const place = (table: "library_file" | "library_link", list: ReturnType<typeof back>) =>
    on(
      `UPDATE ${table} SET space = 'page', replaced_by = NULL, trashed_at = NULL, purge_after = NULL, trashed_via = NULL,
         folder_id = x.value ->> 'folder', name = x.value ->> 'name' FROM json_each(?2) x
       WHERE ${table}.user_id = ?1 AND ${table}.id = x.value ->> 'id'`,
      JSON.stringify(list),
    );
  const trash = (
    table: "library_file" | "library_link" | "library_folder",
    list: { id: string; via: string | null }[],
  ) =>
    on(
      `UPDATE ${table} SET trashed_at = ?3, purge_after = ?4, trashed_via = x.value ->> 'via',
         space = ${table === "library_folder" ? "space" : spaceHere(table, "'page'")} FROM json_each(?2) x
       WHERE ${table}.user_id = ?1 AND ${table}.id = x.value ->> 'id' AND ${table}.trashed_at IS NULL`,
      JSON.stringify(list),
      now,
      due,
    );
  return overDraft(db, userId, seen, now, [
    trashPicture(
      db,
      userId,
      now,
      due,
      "id = (SELECT draft_picture FROM public_page WHERE user_id = ?1) AND id IS NOT ?4",
      pictureIn(rows)?.file_id ?? null,
    ),
    on("UPDATE public_page SET draft_title = NULL, draft_about = NULL, draft_picture = NULL WHERE user_id = ?1"),
    // Without a parent first: a folder may be named before the one it lies in.
    on(
      `INSERT INTO library_folder (id, user_id, name, space, created_at, updated_at)
       SELECT x.value ->> 'id', ?1, x.value ->> 'name', 'page', ?3, ?3 FROM json_each(?2) x`,
      JSON.stringify(made),
      now,
    ),
    on(
      `UPDATE library_folder SET name = x.value ->> 'name', parent_id = x.value ->> 'parent' FROM json_each(?2) x
       WHERE library_folder.user_id = ?1 AND library_folder.id = x.value ->> 'id'`,
      JSON.stringify(folders),
    ),
    on(
      `UPDATE public_section SET folder_id = x.value ->> 'id' FROM json_each(?2) x
       WHERE public_section.user_id = ?1 AND public_section.id = x.value ->> 'section'`,
      JSON.stringify(made),
    ),
    place("library_file", filesBack),
    place("library_link", linksBack),
    trash("library_file", away(draft.files)),
    trash("library_link", away(draft.links)),
    trash(
      "library_folder",
      [...going].map(([id, via]) => ({ id, via })),
    ),
    ...setVisibility(
      db,
      userId,
      items.filter((i) => i.visibility === "me" && here.has(sourceOf(i))).map((i) => i.id),
      "page",
      now,
    ),
  ]);
}

/**
 * How many items an Undo All gives back to visitors: confirmed, taken off since, and still there to come back
 * (`sourcesLeft`). The owner is asked first with this number, and it counts for the account's writes of the day.
 */
export const shownAgain = (rows: Rows, now: number): number =>
  rows.items.filter(
    (i) =>
      i.role === "item" &&
      i.visibility === "me" &&
      (i.url ?? i.ext) !== null &&
      (i.purge_after === null || i.purge_after > now + RESTORE_MARGIN_MS),
  ).length;
