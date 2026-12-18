// Every library_file read and write the library routes and the export make. Each
// statement names the owner in its WHERE (LIB-01) and every write is one guarded UPDATE: none inserts, so no order of
// rename, trash, restore and purge can resurrect a row or leave a ghost (LIB-12). Bytes move only through U's quota
// builders, never here.

import { EXTS, isFormat, isNative, previewTier } from "../../../public/js/shared/formats.js";
import { DAY_MS } from "../../../public/js/shared/units.js";
import { NAME_MAX } from "../../shared/name-rule.ts";
import type { BatchDb, Db, Statement } from "../auth/db.ts";
import { IDLE_DAYS } from "../auth/sessions.ts";
import { DAY_HELD } from "../convert/codes.ts";
import { type Info, infoSchema } from "../convert/contract.ts";
import { base64url, fromBase64url } from "../ids.ts";
import { natural, renamed, suffixed } from "./names.ts";

export type LibDb = BatchDb;
export const libDbOf = (binding: unknown): LibDb => binding as LibDb;

export const UP_NEXT_MAX = 12;
const PAGE_SIZE = 200;
/** A restore closes this long before a file or folder is due, so clock skew cannot bring back a row whose bytes are going. */
export const RESTORE_MARGIN_MS = 300_000;
/** D1 binds at most 100 parameters a statement; an id list stays under it with room for the fixed ones. */
const IDS_PER_STATEMENT = 90;

export const marks = (from: number, n: number): string =>
  Array.from({ length: n }, (_, i) => `?${from + i}`).join(", ");
/** The files that take a library slot and quota (not refused, not purged); `col` is the status column as the query names it. */
export const countedFile = (col = "status"): string => `${col} IN ('checking', 'ready')`;
export const chunks = <T>(list: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(list.length / IDS_PER_STATEMENT) }, (_, i) =>
    list.slice(i * IDS_PER_STATEMENT, (i + 1) * IDS_PER_STATEMENT),
  );

/** The owner's rows among `ids`, as `select` reads them, in calls under D1's bind limit. `select` ends in a WHERE on ?1, the owner. */
export async function among<T>(db: Db, userId: string, ids: readonly string[], select: string): Promise<T[]> {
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

/** A destination ?3 that is the root or a live folder of the owner ?1. */
export const PARENT_LIVE =
  "(?3 IS NULL OR EXISTS (SELECT 1 FROM library_folder WHERE id = ?3 AND user_id = ?1 AND trashed_at IS NULL))";

/**
 * The serving rule, written once (LIB-14): the aliases are f for the file row and u for the owner. The conversion's
 * start and publish import it, so what a presenter may fetch and what a conversion may publish never drift.
 */
export const SERVABLE_FROM = "library_file f JOIN app_user u ON u.id = f.user_id";
export const SERVABLE_WHERE =
  "f.status = 'ready' AND f.trashed_at IS NULL AND f.disabled_at IS NULL AND u.status = 'active' AND u.suspended_at IS NULL";
/** The same rule for one owner: ?1 is the owner. */
const SERVABLE_SQL = `f.user_id = ?1 AND ${SERVABLE_WHERE}`;

/** The table's own constant extensions, never input, as an SQL list. */
const sqlList = (exts: readonly string[]): string => exts.map((e) => `'${e}'`).join(", ");
/**
 * A servable file a screen can show now (formats.js `presentable`): a format of the table, and native or its
 * version's conversion done. Not part of the serving rule, which a conversion must pass before it can be done.
 */
const PRESENTABLE_SQL = `f.ext IN (${sqlList(EXTS)}) AND (f.ext IN (${sqlList(EXTS.filter(isNative))})
  OR EXISTS (SELECT 1 FROM derived d WHERE d.file_id = f.id AND d.version = f.version AND d.owner_kind = 'library' AND d.status = 'done'))`;
/**
 * A fetch on behalf of a screen also needs the pairing's session to be alive, neither expired nor idle as `lookup` reads
 * it: ?2 is its public id, ?3 the time.
 */
const PINNED_SQL = `EXISTS (SELECT 1 FROM phone_session s WHERE s.public_id = ?2 AND s.user_id = f.user_id AND s.expires_at > ?3 AND s.last_seen_at + ${IDLE_DAYS * DAY_MS} > ?3)`;

/** The phone session a read is made on behalf of; `null` leaves the session out, for a read the member's own request makes. */
export interface Pinned {
  publicId: string;
  now: number;
}

export interface Ref {
  id: string;
  version: number;
}

export interface Servable {
  id: string;
  version: number;
  name: string;
  ext: string;
  bytes: number;
  r2Key: string;
  sha256: string | null;
  crc32: number | null;
  updatedAt: number;
  /** The folder it sits in; null at the root. */
  folderId: string | null;
}

interface ServableRow {
  id: string;
  version: number;
  name: string;
  ext: string;
  bytes: number;
  r2_key: string;
  sha256: string | null;
  crc32: number | null;
  updated_at: number;
  folder_id: string | null;
}

const SERVABLE_COLUMNS =
  "f.id, f.version, f.name, f.ext, f.bytes, f.r2_key, f.sha256, f.crc32, f.updated_at, f.folder_id";
const servableOf = (r: ServableRow): Servable => ({
  id: r.id,
  version: r.version,
  name: r.name,
  ext: r.ext,
  bytes: r.bytes,
  r2Key: r.r2_key,
  sha256: r.sha256,
  crc32: r.crc32,
  updatedAt: r.updated_at,
  folderId: r.folder_id,
});

const pinnedSql = (pinned: Pinned | null) => (pinned ? ` AND ${PINNED_SQL}` : "");
const pinnedBinds = (pinned: Pinned | null): unknown[] => (pinned ? [pinned.publicId, pinned.now] : []);

/** The refs that are servable right now, by id, in one query per 90. A ref naming another version is not servable. */
export async function servable(
  db: Db,
  userId: string,
  refs: readonly Ref[],
  pinned: Pinned | null,
): Promise<Map<string, Servable>> {
  const found = new Map<string, Servable>();
  const first = pinned ? 4 : 2;
  for (const part of chunks(refs)) {
    const { results } = await db
      .prepare(
        `SELECT ${SERVABLE_COLUMNS} FROM ${SERVABLE_FROM} WHERE ${SERVABLE_SQL}${pinnedSql(pinned)}
         AND f.id IN (${marks(first, part.length)})`,
      )
      .bind(userId, ...pinnedBinds(pinned), ...part.map((r) => r.id))
      .all<ServableRow>();
    const wanted = new Map(part.map((r) => [r.id, r.version]));
    for (const row of results) if (wanted.get(row.id) === row.version) found.set(row.id, servableOf(row));
  }
  return found;
}

export type View = "files" | "trash";
export type Sort = "updated" | "name" | "size" | "kind";

interface DerivedState {
  state: "none" | "preparing" | "ready" | "failed";
  stage: string | null;
  /** The converter's code when the state is failed or a skip is held to the next day (convert/codes.ts); null otherwise. */
  error: string | null;
  pages: number | null;
  fontsMissing: string[];
  /** What the conversion read from the file; null before it ends or when it found nothing. */
  info: Info | null;
}

export interface FileRow {
  id: string;
  version: number;
  name: string;
  ext: string;
  bytes: number;
  status: string;
  refusal: string | null;
  createdAt: number;
  updatedAt: number;
  lastPresentedAt: number | null;
  openedAt: number | null;
  /** The folder it sits in; null at the root. */
  folderId: string | null;
  selected: boolean;
  trashedAt: number | null;
  purgeAfter: number | null;
  disabled: boolean;
  derived: DerivedState;
  /** The name of the folder the file sits in; set only on Up Next's rows from other folders (a root file has none). */
  folder?: string;
}

interface DbFile {
  id: string;
  version: number;
  name: string;
  ext: string;
  bytes: number;
  status: string;
  refusal: string | null;
  created_at: number;
  updated_at: number;
  last_presented_at: number | null;
  opened_at: number | null;
  folder_id: string | null;
  selected_at: number | null;
  trashed_at: number | null;
  purge_after: number | null;
  disabled_at: number | null;
  d_status: string | null;
  d_stage: string | null;
  d_error: string | null;
  d_pages: number | null;
  d_fonts: string | null;
  d_meta: string | null;
}

const ROW_SQL = `SELECT f.id, f.version, f.name, f.ext, f.bytes, f.status, f.refusal, f.created_at, f.updated_at, f.last_presented_at,
  f.opened_at, f.folder_id, f.selected_at, f.trashed_at, f.purge_after, f.disabled_at,
  d.status AS d_status, d.stage AS d_stage, d.error AS d_error, d.pages AS d_pages, d.fonts_missing AS d_fonts, d.meta AS d_meta
  FROM library_file f LEFT JOIN derived d ON d.file_id = f.id AND d.version = f.version
  WHERE f.user_id = ?1 AND f.status != 'purged'`;

const DERIVED_STATE: Record<string, DerivedState["state"]> = {
  queued: "preparing",
  running: "preparing",
  done: "ready",
  // A video's 720p and thumbnail are stored: the row shows while a full encode runs, and stays when none finishes.
  ready720: "ready",
  failed: "failed",
};

/**
 * A skip for a full queue is a wait (the next free slot or the sweep starts it): preparing. One held to the next UTC day
 * (DAY_HELD) heals itself, so it is never failed: a file the page shows as itself keeps its original (none), any other
 * reads preparing, and either carries its code for the page's one line. One a switch made stays none.
 */
function derivedStateOf(
  status: string | null,
  error: string | null,
  ext: string,
): Pick<DerivedState, "state" | "error"> {
  if (status !== "skipped") {
    const state = DERIVED_STATE[status ?? ""] ?? "none";
    return { state, error: state === "failed" ? error : null };
  }
  if (error === "queue_full") return { state: "preparing", error: null };
  if (!(DAY_HELD as readonly (string | null)[]).includes(error)) return { state: "none", error: null };
  const shownAsItself = isFormat(ext) && previewTier(ext, false) !== "thumb-only";
  return { state: shownAsItself ? "none" : "preparing", error };
}

function fontsOf(text: string | null): string[] {
  try {
    const parsed: unknown = text === null ? [] : JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((n): n is string => typeof n === "string") : [];
  } catch {
    return [];
  }
}

/** Stored text read through the same schema that admitted it, so a row never answers more than the schema allows. */
function infoOf(text: string | null): Info | null {
  try {
    const r = infoSchema.safeParse(text === null ? null : JSON.parse(text));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

const rowOf = (r: DbFile): FileRow => ({
  id: r.id,
  version: r.version,
  name: r.name,
  ext: r.ext,
  bytes: r.bytes,
  status: r.status,
  refusal: r.refusal,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  lastPresentedAt: r.last_presented_at,
  openedAt: r.opened_at,
  folderId: r.folder_id,
  selected: r.selected_at !== null && r.trashed_at === null,
  trashedAt: r.trashed_at,
  purgeAfter: r.purge_after,
  disabled: r.disabled_at !== null,
  derived: {
    ...derivedStateOf(r.d_status, r.d_error, r.ext),
    stage: r.d_stage,
    pages: r.d_pages,
    fontsMissing: fontsOf(r.d_fonts),
    info: infoOf(r.d_meta),
  },
});

/** One file of this owner that has not been purged, trashed or not; null for an unknown or foreign id (LIB-01). */
export async function fileRow(db: Db, userId: string, id: string): Promise<FileRow | null> {
  const row = await db.prepare(`${ROW_SQL} AND f.id = ?2`).bind(userId, id).first<DbFile>();
  return row ? rowOf(row) : null;
}

const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The sort a view uses. Trash is by due time, soonest first; `updated` is newest first, `size` largest first. */
const orders: Record<Sort, (a: FileRow, b: FileRow) => number> = {
  updated: (a, b) => b.updatedAt - a.updatedAt || byId(b.id, a.id),
  name: (a, b) => natural.compare(a.name, b.name) || byId(a.id, b.id),
  size: (a, b) => b.bytes - a.bytes || byId(a.id, b.id),
  kind: (a, b) => natural.compare(a.ext, b.ext) || natural.compare(a.name, b.name) || byId(a.id, b.id),
};
const trashOrder = (a: FileRow, b: FileRow): number => (a.purgeAfter ?? 0) - (b.purgeAfter ?? 0) || byId(a.id, b.id);

/**
 * A cursor is the sort it was made for, the last row's id and the one value its view sorts by, as UTF-8 JSON in
 * base64url (`btoa` alone takes Latin-1 only): it still works after that row is deleted.
 */
const KEY_FIELDS = ["updatedAt", "name", "bytes", "purgeAfter", "kind"] as const;
type KeyField = (typeof KEY_FIELDS)[number];
/** The longest id a route accepts. */
export const ID_MAX_CHARS = 64;
/** The base64 length of the largest cursor: the longest field tag, the longest id and a name at 4 UTF-8 bytes a character. */
export const CURSOR_MAX_CHARS = Math.ceil(
  ((2 + Math.max(...KEY_FIELDS.map((f) => f.length)) + 2 + 1 + ID_MAX_CHARS + 2 + 1 + NAME_MAX * 4 + 12) * 4) / 3,
);
const keyField = (view: View, sort: Sort): KeyField =>
  view === "trash"
    ? "purgeAfter"
    : sort === "updated"
      ? "updatedAt"
      : sort === "name"
        ? "name"
        : sort === "kind"
          ? "kind"
          : "bytes";

interface Cursor {
  id: string;
  key: string | number;
}
const cursorOf = (r: FileRow, field: KeyField): string => {
  const key = field === "purgeAfter" ? (r.purgeAfter ?? 0) : field === "kind" ? `${r.ext}\0${r.name}` : r[field];
  return base64url(new TextEncoder().encode(JSON.stringify([field, r.id, key])));
};

function readCursor(text: string, field: KeyField): Cursor | null {
  try {
    const c: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(fromBase64url(text)),
    );
    if (!Array.isArray(c) || c.length !== 3) return null;
    const [tag, id, key] = c as [unknown, unknown, unknown];
    if (tag !== field) return null;
    const keyOk = field === "name" || field === "kind" ? typeof key === "string" : Number.isSafeInteger(key);
    return typeof id === "string" && keyOk ? { id, key: key as string | number } : null;
  } catch {
    return null;
  }
}

/** A cursor's row stands in for the real one in the comparator: only the field that orders the view is read. */
const asRow = (c: Cursor, field: KeyField): FileRow => {
  const [ext = "", name = ""] = field === "kind" ? String(c.key).split("\0") : [];
  return (field === "kind" ? { id: c.id, ext, name } : { id: c.id, [field]: c.key }) as unknown as FileRow;
};

export type Page = { ok: true; files: FileRow[]; next: string | null } | { ok: false };

/**
 * One page of the files view or the trash view. The rows come from one indexed read of the owner's prefix, which
 * LIBRARY_MAX_FILES bounds, so every sort is in memory and the cursor is keyset over (sort key, id). `ok: false` is a
 * cursor that is not ours.
 */
export async function listFiles(
  db: Db,
  userId: string,
  view: View,
  sort: Sort,
  cursor: string | null,
  folderId: string | null = null,
  reverse = false,
): Promise<Page> {
  const field = keyField(view, sort);
  const after = cursor === null ? null : readCursor(cursor, field);
  if (cursor !== null && !after) return { ok: false };
  // The trash lists a file the user trashed itself; one a trashed folder took is part of that folder's row.
  const { results } = await db
    .prepare(
      view === "trash"
        ? `${ROW_SQL} AND f.trashed_at IS NOT NULL AND f.trashed_via IS NULL`
        : `${ROW_SQL} AND f.trashed_at IS NULL AND f.folder_id IS ?2`,
    )
    .bind(userId, ...(view === "trash" ? [] : [folderId]))
    .all<DbFile>();
  const base = view === "trash" ? trashOrder : orders[sort];
  const order = reverse && view !== "trash" ? (a: FileRow, b: FileRow) => base(b, a) : base;
  const sorted = results.map(rowOf).sort(order);
  const rest = after ? sorted.filter((r) => order(r, asRow(after, field)) > 0) : sorted;
  const files = rest.slice(0, PAGE_SIZE);
  const last = files.at(-1);
  return {
    ok: true,
    files,
    next: rest.length > PAGE_SIZE && last ? cursorOf(last, field) : null,
  };
}

/** Every file of the owner in one view, for the whole-library read: the files view's rows in every folder, or the trash's own rows. */
export async function allFiles(db: Db, userId: string, view: View): Promise<FileRow[]> {
  const { results } = await db
    .prepare(`${ROW_SQL} AND f.trashed_at IS ${view === "trash" ? "NOT NULL AND f.trashed_via IS NULL" : "NULL"}`)
    .bind(userId)
    .all<DbFile>();
  return results.map(rowOf).sort(view === "trash" ? trashOrder : orders.updated);
}

/** Opening a file (a preview or download link minted) is its last use; only this owner's row can change. */
export async function markOpened(db: Db, userId: string, id: string, now: number): Promise<void> {
  await db.prepare("UPDATE library_file SET opened_at = ?3 WHERE user_id = ?1 AND id = ?2").bind(userId, id, now).run();
}

/** Up Next as ids, in tick order, trashed rows left out. */
const SELECTED_SQL = "user_id = ?1 AND selected_at IS NOT NULL AND trashed_at IS NULL AND status != 'purged'";
const SELECTED_COUNT = `(SELECT count(*) FROM library_file WHERE ${SELECTED_SQL})`;

/** Up Next's rows whose id is not in `shown`: the files ticked in other folders, which the Up Next card still lists. */
export async function upNextElsewhere(db: Db, userId: string, shown: ReadonlySet<string>): Promise<FileRow[]> {
  const { results } = await db
    .prepare(`${ROW_SQL} AND f.selected_at IS NOT NULL AND f.trashed_at IS NULL ORDER BY f.selected_at, f.id`)
    .bind(userId)
    .all<DbFile>();
  const { results: homes } = await db
    .prepare(
      `SELECT f.id, g.name FROM library_file f JOIN library_folder g ON g.id = f.folder_id AND g.user_id = f.user_id
       WHERE f.user_id = ?1 AND f.selected_at IS NOT NULL AND f.trashed_at IS NULL`,
    )
    .bind(userId)
    .all<{ id: string; name: string }>();
  const folderOf = new Map(homes.map((h) => [h.id, h.name]));
  return results
    .filter((r) => !shown.has(r.id))
    .map((r) => {
      const folder = folderOf.get(r.id);
      return folder === undefined ? rowOf(r) : { ...rowOf(r), folder };
    });
}

export async function upNext(db: Db, userId: string): Promise<string[]> {
  const { results } = await db
    .prepare(`SELECT id FROM library_file WHERE ${SELECTED_SQL} ORDER BY selected_at, id`)
    .bind(userId)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

export interface Overview {
  quota: { used: number; reserved: number; limit: number };
  trash: { count: number; bytes: number };
}

export async function overview(db: Db, userId: string, defaultQuota: number): Promise<Overview> {
  const user = await db
    .prepare("SELECT used_bytes, reserved_bytes, quota_bytes FROM app_user WHERE id = ?1")
    .bind(userId)
    .first<{
      used_bytes: number;
      reserved_bytes: number;
      quota_bytes: number | null;
    }>();
  const trash = await db
    .prepare(
      // The count is the trash's rows: a file a trashed folder took is part of that folder's row; the bytes are all of them.
      `SELECT COALESCE(SUM(trashed_via IS NULL), 0)
           + (SELECT count(*) FROM library_folder WHERE user_id = ?1 AND trashed_at IS NOT NULL AND trashed_via IS NULL)
           + (SELECT count(*) FROM library_link WHERE user_id = ?1 AND trashed_at IS NOT NULL AND trashed_via IS NULL) AS n,
         COALESCE(SUM(bytes), 0) AS b FROM library_file
       WHERE user_id = ?1 AND trashed_at IS NOT NULL AND status != 'purged'`,
    )
    .bind(userId)
    .first<{ n: number; b: number }>();
  return {
    quota: {
      used: user?.used_bytes ?? 0,
      reserved: user?.reserved_bytes ?? 0,
      limit: user?.quota_bytes ?? defaultQuota,
    },
    trash: { count: trash?.n ?? 0, bytes: trash?.b ?? 0 },
  };
}

export type Change = "ok" | "not_found" | "bad_request" | "up_next_full";

const OWNED = "user_id = ?1 AND id = ?2 AND status != 'purged'";

/** The base name replaces the stem and the extension stays; a rename is not a content change, so `updated_at` stays. */
export async function rename(db: Db, userId: string, id: string, base: string): Promise<Change> {
  const row = await db
    .prepare(`SELECT ext, folder_id FROM library_file WHERE ${OWNED} AND trashed_at IS NULL`)
    .bind(userId, id)
    .first<{ ext: string; folder_id: string | null }>();
  if (!row) return "not_found";
  const wanted = renamed(base, row.ext);
  if (wanted === null) return "bad_request";
  const name = await freeName(db, userId, wanted, id, row.folder_id);
  const done = await db
    .prepare(`UPDATE library_file SET name = ?3 WHERE ${OWNED} AND trashed_at IS NULL AND ext = ?4`)
    .bind(userId, id, name, row.ext)
    .run();
  return done.meta.changes === 1 ? "ok" : "not_found";
}

/**
 * The name a new or renamed file keeps (D20): `wanted`, or with ` 2`, ` 3` when another of the owner's files in
 * the same folder (null: the root) that is not in the trash already has it, compared without case. `exceptId` is the
 * file being renamed. A race between two writers can still leave a twin; both files are kept either way.
 */
export async function freeName(
  db: Db,
  userId: string,
  wanted: string,
  exceptId: string | null,
  folderId: string | null,
): Promise<string> {
  const held = await liveNamed(db, userId, folderId);
  return suffixed(wanted, new Set(held.filter((f) => f.id !== exceptId).map((f) => f.name.toLowerCase())));
}

/** The ids of the owner's live files in the folder (null: the root) named `name`, compared without case: what a Replace trashes. */
export async function holdersOf(db: Db, userId: string, name: string, folderId: string | null): Promise<string[]> {
  return (await liveNamed(db, userId, folderId))
    .filter((f) => f.name.toLowerCase() === name.toLowerCase())
    .map((f) => f.id);
}

/** Folded in JS, not SQL: SQLite's lower() is ASCII-only, so "Été" and "été" would not collide. */
async function liveNamed(db: Db, userId: string, folderId: string | null): Promise<{ id: string; name: string }[]> {
  const { results } = await db
    .prepare(
      "SELECT id, name FROM library_file WHERE user_id = ?1 AND trashed_at IS NULL AND status != 'purged' AND folder_id IS ?2",
    )
    .bind(userId, folderId)
    .all<{ id: string; name: string }>();
  return results;
}

/** Absolute state: ticking a ticked row, or unticking an unticked one, is a success that changes nothing. */
export async function setSelected(
  db: Db,
  userId: string,
  id: string,
  selected: boolean,
  now: number = Date.now(),
): Promise<Change> {
  const row = await db
    .prepare(`SELECT selected_at FROM library_file WHERE ${OWNED} AND trashed_at IS NULL`)
    .bind(userId, id)
    .first<{ selected_at: number | null }>();
  if (!row) return "not_found";
  if (!selected) {
    await db
      .prepare(`UPDATE library_file SET selected_at = NULL WHERE ${OWNED} AND trashed_at IS NULL`)
      .bind(userId, id)
      .run();
    return "ok";
  }
  if (row.selected_at !== null) return "ok";
  const done = await db
    .prepare(
      `UPDATE library_file SET selected_at = ?3
       WHERE ${OWNED} AND trashed_at IS NULL AND status = 'ready' AND disabled_at IS NULL AND selected_at IS NULL
         AND ${SELECTED_COUNT} < ${UP_NEXT_MAX}`,
    )
    .bind(userId, id, now)
    .run();
  if (done.meta.changes === 1) return "ok";
  const again = await fileRow(db, userId, id);
  return again?.selected ? "ok" : again && again.status === "ready" && !again.disabled ? "up_next_full" : "not_found";
}

/**
 * The whole of Up Next in one batch: rows not named lose their tick, each named row gets `now + position`, guarded as
 * a tick is. Returns the order that resulted, which is what the caller shows.
 */
export async function setUpNext(db: LibDb, userId: string, ids: readonly string[], now: number): Promise<string[]> {
  const kept = [...new Set(ids)].slice(0, UP_NEXT_MAX);
  const clear = db
    .prepare(
      `UPDATE library_file SET selected_at = NULL
       WHERE user_id = ?1 AND selected_at IS NOT NULL AND trashed_at IS NULL AND id NOT IN (${marks(2, kept.length || 1)})`,
    )
    .bind(userId, ...(kept.length ? kept : [""]));
  const set = kept.map((id, i) =>
    db
      .prepare(
        `UPDATE library_file SET selected_at = ?3
         WHERE ${OWNED} AND trashed_at IS NULL AND status = 'ready' AND disabled_at IS NULL
           AND (selected_at IS NOT NULL OR ${SELECTED_COUNT} < ${UP_NEXT_MAX})`,
      )
      .bind(userId, id, now + i),
  );
  await db.batch([clear, ...set]);
  return upNext(db, userId);
}

/** Into the trash, due `trashDays` on. The tick stays, so a restore puts the file back in its Up Next place. */
export const trashStatement = (db: Db, userId: string, id: string, now: number, trashDays: number): Statement =>
  db
    .prepare(`UPDATE library_file SET trashed_at = ?3, purge_after = ?4 WHERE ${OWNED} AND trashed_at IS NULL`)
    .bind(userId, id, now, now + trashDays * DAY_MS);

export async function trash(db: Db, userId: string, id: string, now: number, trashDays: number): Promise<Change> {
  const done = await trashStatement(db, userId, id, now, trashDays).run();
  return done.meta.changes === 1 ? "ok" : "not_found";
}

/**
 * Back from the trash while it is more than the margin from due. A file whose tick would be the 13th loses the tick in
 * the same statement. The purge takes `purge_after <= now`, so the two sets never meet.
 */
export const restoreStatement = (db: Db, userId: string, id: string, now: number): Statement =>
  db
    .prepare(
      // A file whose folder is itself in the trash (or gone) comes back to the root, where it can be seen.
      `UPDATE library_file SET trashed_at = NULL, purge_after = NULL,
         folder_id = CASE WHEN folder_id IS NULL OR EXISTS (
           SELECT 1 FROM library_folder g WHERE g.id = library_file.folder_id AND g.trashed_at IS NULL) THEN folder_id END,
         selected_at = CASE WHEN selected_at IS NOT NULL AND ${SELECTED_COUNT} >= ${UP_NEXT_MAX} THEN NULL ELSE selected_at END
       WHERE ${OWNED} AND trashed_at IS NOT NULL AND trashed_via IS NULL AND purge_after > ?3`,
    )
    .bind(userId, id, now + RESTORE_MARGIN_MS);

export async function restore(db: Db, userId: string, id: string, now: number): Promise<Change> {
  const done = await restoreStatement(db, userId, id, now).run();
  return done.meta.changes === 1 ? "ok" : "not_found";
}

/**
 * Delete Now and Empty Trash: the trashed rows named (or all of them) become due at once, which closes restore, and
 * the purge alarm does the rest. Returns how many became due.
 */
export async function makeDue(db: Db, userId: string, ids: readonly string[] | "all", now: number): Promise<number> {
  const due = "user_id = ?1 AND trashed_at IS NOT NULL AND status != 'purged' AND purge_after > ?2";
  if (ids === "all") {
    return (
      await db
        .prepare(`UPDATE library_file SET purge_after = ?2 WHERE ${due}`)
        .bind(userId, now - 1)
        .run()
    ).meta.changes;
  }
  let n = 0;
  for (const part of chunks(ids)) {
    n += (
      await db
        .prepare(`UPDATE library_file SET purge_after = ?2 WHERE ${due} AND id IN (${marks(3, part.length)})`)
        .bind(userId, now - 1, ...part)
        .run()
    ).meta.changes;
  }
  return n;
}

/** What the library source lists: Up Next first in its order, then the newest, at most `limit`, every one presentable. */
export async function servableRecent(
  db: Db,
  userId: string,
  pinned: Pinned | null,
  limit: number,
): Promise<Servable[]> {
  const { results } = await db
    .prepare(
      `SELECT ${SERVABLE_COLUMNS} FROM ${SERVABLE_FROM} WHERE ${SERVABLE_SQL}${pinnedSql(pinned)}
       AND ${PRESENTABLE_SQL}
       ORDER BY f.selected_at IS NULL, f.selected_at, f.updated_at DESC, f.id LIMIT ?${pinned ? 4 : 2}`,
    )
    .bind(userId, ...pinnedBinds(pinned), limit)
    .all<ServableRow>();
  return results.map(servableOf);
}

/** The approve's batch: the files a screen was just given are the last presented. Only this owner's rows can change. */
export function markPresented(db: Db, userId: string, ids: readonly string[], now: number): Statement[] {
  return chunks(ids).map((part) =>
    db
      .prepare(`UPDATE library_file SET last_presented_at = ?2 WHERE user_id = ?1 AND id IN (${marks(3, part.length)})`)
      .bind(userId, now, ...part),
  );
}
