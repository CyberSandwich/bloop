// The draft of a public page: what lies in the library's space `page`, and the draft words and picture on the page's row.
// `compareDraft` says how it differs from what was confirmed (rows.ts): Confirm (confirm.ts) does what it lists, and the
// page view reads from it whether anything waits. Nothing of the difference is stored.
import { DAY_MS } from "../../../public/js/shared/units.js";
import type { pageBody } from "../../shared/contract/requests-public.ts";
import { FOLDERS_MAX, ITEMS_MAX, type PublicKind, TITLE_MAX } from "../../shared/public/manifest.ts";
import { type BatchDb, type Db, isConstraintError, type Statement } from "../auth/db.ts";
import { newRef } from "../ids.ts";
import { bump } from "./items.ts";
import { type ItemRow, kindOf, pictureIn, type Rows, sourceOf } from "./rows.ts";

interface FolderRow {
  id: string;
  parent: string | null;
  name: string;
}
export interface SourceRow {
  id: string;
  name: string;
  /** Null for a link. */
  ext: string | null;
  folder: string | null;
  space: "page" | "replaced";
  /** In place of this one on the page, for `replaced`. */
  by: string | null;
  status: string;
}
/** The page's folders, files and links as they lie in the library now, and which draft that is. */
export interface Draft {
  rev: number;
  folders: FolderRow[];
  files: SourceRow[];
  links: SourceRow[];
}

export async function readDraft(db: BatchDb, userId: string): Promise<Draft> {
  const read = (sql: string) => db.prepare(sql).bind(userId);
  const [page, folders, files, links] = await db.batch([
    read("SELECT draft_rev AS rev FROM public_page WHERE user_id = ?1"),
    read(
      `SELECT id, parent_id AS parent, name FROM library_folder
       WHERE user_id = ?1 AND space = 'page' AND trashed_at IS NULL ORDER BY created_at, id`,
    ),
    read(
      `SELECT id, name, ext, folder_id AS folder, space, replaced_by AS by, status FROM library_file
       WHERE user_id = ?1 AND space IN ('page', 'replaced') AND trashed_at IS NULL AND status != 'purged' ORDER BY created_at, id`,
    ),
    read(
      `SELECT id, name, NULL AS ext, folder_id AS folder, space, replaced_by AS by, 'ready' AS status FROM library_link
       WHERE user_id = ?1 AND space IN ('page', 'replaced') AND trashed_at IS NULL ORDER BY created_at, id`,
    ),
  ]);
  return {
    rev: ((page?.results?.[0] as { rev: number } | undefined) ?? { rev: 0 }).rev,
    folders: (folders?.results ?? []) as FolderRow[],
    files: (files?.results ?? []) as SourceRow[],
    links: (links?.results ?? []) as SourceRow[],
  };
}

/** No longer than a title may be, and never half of a character: stored, a half becomes three signs, past what the page takes. */
const folderTitle = (name: string): string => name.slice(0, TITLE_MAX).replace(/\p{Cs}$/u, "");
/** A file's title on the page is its name without the ending. */
export function titleOf({ name, ext }: Pick<SourceRow, "name" | "ext">): string {
  const bare = ext === null ? name : name.replace(/\.[^.]+$/, "");
  return folderTitle(bare || name);
}

interface PlannedFolder {
  /** The page's own id of it, and the library's. */
  id: string;
  folder: string;
  title: string;
  parent: string | null;
  /** `new`, `changed`: another title or place than was confirmed. */
  how: "same" | "changed" | "new";
}
interface PlannedItem {
  source: string;
  link: boolean;
  kind: PublicKind;
  title: string;
  /** The page's own id of its folder. */
  folder: string | null;
  /** Null for a new one. */
  item: ItemRow | null;
  /** `other`: the item shows another source now. `again`: confirmed before, and shown to nobody since. */
  how: "same" | "changed" | "again" | "other" | "new";
}
export interface Difference {
  folders: PlannedFolder[];
  items: PlannedItem[];
  /** Folders and items, by the page's ids, that are no longer there. */
  goneFolders: string[];
  goneItems: string[];
  title: string | null;
  about: string | null;
  /** Undefined: as confirmed. Null: none. Else the file of the new one. */
  picture: string | null | undefined;
}

const kindOfSource = (s: SourceRow): PublicKind => kindOf({ link_id: s.ext === null ? s.id : null, ext: s.ext });
/** Whether what lies on the page unconfirmed is new there: of a kind that is open, and not refused by its check. */
export const isNew = (s: SourceRow, kinds: readonly PublicKind[]): boolean =>
  kinds.includes(kindOfSource(s)) && (s.status === "ready" || s.status === "checking");

/**
 * An item goes on with its source as long as that lies on the page. Of the rest only what is new counts (`isNew`): any
 * other file on the page is left out, which the page says on it, and neither Confirm nor Undo All touches it.
 */
export function compareDraft(rows: Rows, draft: Draft, kinds: readonly PublicKind[]): Difference {
  const known = new Map(rows.sections.map((s) => [s.folder_id, s]));
  const idOf = new Map(draft.folders.map((f) => [f.id, known.get(f.id)?.id ?? newRef()]));
  const place = (folder: string | null): string | null => (folder === null ? null : (idOf.get(folder) ?? null));
  const folders = draft.folders.map((f): PlannedFolder => {
    const was = known.get(f.id);
    const now = { id: idOf.get(f.id) as string, folder: f.id, title: folderTitle(f.name), parent: place(f.parent) };
    const same = was?.title === now.title && was.parent_id === now.parent;
    return { ...now, how: was === undefined ? "new" : same ? "same" : "changed" };
  });

  const shown = new Map(rows.items.filter((i) => i.role === "item").map((i) => [sourceOf(i), i]));
  /** The item a source takes over, by the source. */
  const over = new Map<string, ItemRow>();
  const all = [...draft.files, ...draft.links];
  for (const s of all) {
    const item = shown.get(s.id);
    if (s.space === "replaced" && s.by !== null && item && !shown.has(s.by) && !over.has(s.by)) over.set(s.by, item);
  }
  const items: PlannedItem[] = [];
  for (const s of all.filter((x) => x.space === "page")) {
    const link = s.ext === null;
    const kind = kindOfSource(s);
    const now = { source: s.id, link, kind, title: titleOf(s), folder: place(s.folder) };
    const item = shown.get(s.id);
    if (item) {
      const same = item.title === now.title && item.section_id === now.folder;
      items.push({ ...now, item, how: item.visibility !== "page" ? "again" : same ? "same" : "changed" });
      continue;
    }
    if (!isNew(s, kinds)) continue;
    const taken = over.get(s.id) ?? null;
    items.push({ ...now, item: taken, how: taken ? "other" : "new" });
  }
  const stays = new Set(items.flatMap((i) => (i.item ? [i.item.id] : [])));
  const here = new Set(folders.map((f) => f.id));

  const { draft_title: title, draft_about: about, draft_picture: picture } = rows.page;
  const before = pictureIn(rows)?.file_id ?? null;
  const next = picture === null ? before : picture || null;
  return {
    folders,
    items,
    goneFolders: rows.sections.filter((s) => !here.has(s.id)).map((s) => s.id),
    goneItems: [...shown.values()].filter((i) => !stays.has(i.id)).map((i) => i.id),
    title: title === rows.page.title ? null : title,
    about: about === rows.page.about ? null : about,
    picture: next === before ? undefined : next,
  };
}

/** What was only taken off, in the trash or off the page, is not by itself a wait: visitors have lost it already. */
export const waitsIn = (d: Difference): boolean =>
  d.title !== null ||
  d.about !== null ||
  d.picture !== undefined ||
  d.folders.some((f) => f.how !== "same") ||
  d.items.some((i) => i.how !== "same");

export const tooMany = (d: Difference): boolean => d.folders.length > FOLDERS_MAX || d.items.length > ITEMS_MAX;

// ---- Writes of the draft's own row ------------------------------------------------------------------------------------

/** First in a batch that rests on the draft its caller saw: fails all of it once the draft has moved on. */
const stillSeen = (db: Db, userId: string, rev: number): Statement =>
  db.prepare("UPDATE public_page SET id = NULL WHERE user_id = ?1 AND draft_rev IS NOT ?2").bind(userId, rev);
const draftMoved = (db: Db, userId: string, now: number): Statement =>
  db.prepare("UPDATE public_page SET draft_rev = max(draft_rev + 1, ?2) WHERE user_id = ?1").bind(userId, now);

/** The whole batch over the draft as it was seen, or nothing: false once the draft has moved on. */
export async function overDraft(
  db: BatchDb,
  userId: string,
  rev: number,
  now: number,
  batch: readonly Statement[],
): Promise<boolean> {
  try {
    await db.batch([stillSeen(db, userId, rev), ...batch, bump(db, userId, now), draftMoved(db, userId, now)]);
    return true;
  } catch (error) {
    if (isConstraintError(error)) return false;
    throw error;
  }
}

/** The words wait for Confirm; the switches work at once, and the rule reads `downloads` from here for every item. */
export async function changePage(
  db: BatchDb,
  userId: string,
  to: ReturnType<typeof pageBody.parse>,
  now: number,
): Promise<void> {
  const flag = (value: boolean | undefined) => (value === undefined ? null : Number(value));
  const words = to.title !== undefined || to.about !== undefined;
  const switches = [to.on, to.searchable, to.downloads].some((x) => x !== undefined);
  await db.batch([
    db
      .prepare(
        `UPDATE public_page SET draft_title = CASE WHEN ?2 IS NULL THEN draft_title WHEN ?2 IS NOT title THEN ?2 END,
           draft_about = CASE WHEN ?3 IS NULL THEN draft_about WHEN ?3 IS NOT about THEN ?3 END,
           searchable = COALESCE(?4, searchable), downloads = COALESCE(?5, downloads),
           on_at = CASE ?6 WHEN 1 THEN COALESCE(on_at, ?7) WHEN 0 THEN NULL ELSE on_at END WHERE user_id = ?1`,
      )
      .bind(userId, to.title ?? null, to.about ?? null, flag(to.searchable), flag(to.downloads), flag(to.on), now),
    ...(words ? [draftMoved(db, userId, now)] : []),
    ...(switches ? [bump(db, userId, now)] : []),
  ]);
}

/** A file of the picture's space into the trash, which lists none of them: it goes with the rest that is due. */
export const trashPicture = (db: Db, userId: string, now: number, due: number, which: string, value: string | null) =>
  db
    .prepare(
      `UPDATE library_file SET trashed_at = ?2, purge_after = ?3
       WHERE user_id = ?1 AND space = 'picture' AND trashed_at IS NULL AND ${which}`,
    )
    .bind(userId, now, due, value);

/** The draft's picture. One that waited before goes to the trash. */
export async function draftPicture(
  db: BatchDb,
  userId: string,
  rows: Rows,
  file: string | null,
  kinds: readonly PublicKind[],
  now: number,
  due: number,
): Promise<"file_not_found" | "file_type_refused" | null> {
  if (file !== null) {
    const row = await db
      .prepare(
        `SELECT ext FROM library_file WHERE user_id = ?1 AND id = ?2 AND space = 'picture' AND trashed_at IS NULL
           AND status IN ('checking', 'ready')`,
      )
      .bind(userId, file)
      .first<{ ext: string }>();
    if (!row) return "file_not_found";
    if (kindOf({ link_id: null, ext: row.ext }) !== "image" || !kinds.includes("image")) return "file_type_refused";
  }
  const confirmed = pictureIn(rows)?.file_id ?? null;
  await db.batch([
    trashPicture(
      db,
      userId,
      now,
      due,
      `id = (SELECT draft_picture FROM public_page WHERE user_id = ?1) AND id IS NOT ?4
         AND NOT EXISTS (SELECT 1 FROM public_item i WHERE i.file_id = library_file.id)`,
      file,
    ),
    db
      .prepare("UPDATE public_page SET draft_picture = ?2 WHERE user_id = ?1")
      .bind(userId, file === confirmed ? null : (file ?? "")),
    draftMoved(db, userId, now),
  ]);
  return null;
}

/** A picture uploaded this long ago that nobody chose is left over. */
const CHOOSING_MS = DAY_MS;
/** The pictures that neither a draft nor an item names, for the nightly comparison. */
export const trashLeftPictures = (db: Db, now: number, due: number): Statement =>
  db
    .prepare(
      `UPDATE library_file SET trashed_at = ?1, purge_after = ?2
       WHERE space = 'picture' AND trashed_at IS NULL AND created_at < ?3
         AND NOT EXISTS (SELECT 1 FROM public_page p WHERE p.user_id = library_file.user_id AND p.draft_picture = library_file.id)
         AND NOT EXISTS (SELECT 1 FROM public_item i WHERE i.file_id = library_file.id)`,
    )
    .bind(now, due, now - CHOOSING_MS);
