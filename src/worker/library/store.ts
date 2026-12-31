// Every library_file read and write the library routes and the export make. Each
// statement names the owner in its WHERE (LIB-01) and every write is one guarded UPDATE: none inserts, so no order of
// rename, trash, restore and purge can resurrect a row or leave a ghost (LIB-12). Bytes move only through U's quota
// builders, never here.

import { EXTS, isFormat, isModule, isNative, presentable, previewTier } from "../../../public/js/shared/formats.js";
import { DAY_MS } from "../../../public/js/shared/units.js";
import type { BatchDb, Db, Statement } from "../auth/db.ts";
import { IDLE_DAYS } from "../auth/sessions.ts";
import { DAY_HELD, isRetryable } from "../convert/codes.ts";
import { type Info, infoSchema } from "../convert/contract.ts";
import { touchDraft } from "../public/follow.ts";
import { renamed, suffixed } from "./names.ts";
import { atPlace, backInPlace, listed, type Space } from "./place.ts";

export type LibDb = BatchDb;
export const libDbOf = (binding: unknown): LibDb => binding as LibDb;

/** A restore closes this long before a file or folder is due, so clock skew cannot bring back a row whose bytes are going. */
export const RESTORE_MARGIN_MS = 300_000;
/** D1 binds at most 100 parameters a statement; an id list stays under it with room for the fixed ones. */
const IDS_PER_STATEMENT = 90;

export const marks = (from: number, n: number): string =>
  Array.from({ length: n }, (_, i) => `?${from + i}`).join(", ");
/** The files that take a library slot and quota (not refused, not purged); `col` is the status column as the query names it. */
export const countedFile = (col = "status"): string => `${col} IN ('checking', 'ready')`;
const chunks = <T>(list: readonly T[]): T[][] =>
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
const HELD_WHERE = "f.status = 'ready' AND f.disabled_at IS NULL AND u.status = 'active'";
const KEPT_WHERE = `${HELD_WHERE} AND f.trashed_at IS NULL`;
export const SERVABLE_WHERE = `${KEPT_WHERE} AND u.suspended_at IS NULL`;
/** For a file's small picture alone (`Pinned.small`): its owner sees it in the Trash too, until it is due. ?3 is the time. */
const PICTURED_WHERE = `${HELD_WHERE} AND u.suspended_at IS NULL AND (f.purge_after IS NULL OR f.purge_after > ?3)`;
/** The same rule for one owner: ?1 is the owner. */
const SERVABLE_SQL = `f.user_id = ?1 AND ${SERVABLE_WHERE}`;

/** The table's own constant extensions, never input, as an SQL list. */
const sqlList = (exts: readonly string[]): string => exts.map((e) => `'${e}'`).join(", ");
/**
 * A conversion a screen may show: `done`, or a video's `ready720` with no stage, its 720p the last output. With a stage
 * the full encode still runs and replaces that file, which would change it under a screen playing it. Here and not in
 * convert/results.ts, which imports this module: the SQL below is built on load.
 */
export const isFinal = (status: string, stage: string | null): boolean =>
  status === "done" || (status === "ready720" && stage === null);
const FINAL_SQL = "(d.status = 'done' OR (d.status = 'ready720' AND d.stage IS NULL))";
/** A conversion on its way, one held for a free slot or to the next UTC day among them. */
const COMING_SQL = `(d.status IN ('queued', 'running', 'ready720') OR (d.status = 'skipped' AND d.error IN (${sqlList(["queue_full", ...DAY_HELD])})))`;
/**
 * A servable file the phone lists: a format of the table, and one no conversion has to finish first, or its version's
 * conversion final or on its way (`preparing` below). Not part of the serving rule, which a conversion must pass before
 * it can be done. Whether a module is listed is the switch's to say (source-access.ts).
 */
const LISTED_SQL = `f.ext IN (${sqlList(EXTS)}) AND (f.ext IN (${sqlList(EXTS.filter((ext) => isNative(ext) || isModule(ext)))})
  OR EXISTS (SELECT 1 FROM derived d WHERE d.file_id = f.id AND d.version = f.version AND d.owner_kind = 'library' AND (${FINAL_SQL} OR ${COMING_SQL})))`;
/**
 * A fetch on behalf of a screen also needs the pairing's session to be alive, neither expired nor idle as `lookup` reads
 * it: ?2 is its public id, ?3 the time, `owner` the column of the user it must be of.
 */
export function sessionAlive(owner: string): string {
  return `EXISTS (SELECT 1 FROM phone_session s WHERE s.public_id = ?2 AND s.user_id = ${owner} AND s.expires_at > ?3 AND s.last_seen_at + ${IDLE_DAYS * DAY_MS} > ?3)`;
}

/** The phone session a read is made on behalf of; `null` leaves the session out, for a read the member's own request makes. */
export interface Pinned {
  publicId: string;
  now: number;
  /** The read is of the small picture and nothing else, which the Trash shows as well. */
  small?: true;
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
  /** The module's id when the file is one; else null. */
  module: string | null;
  /** Which face of that module it shows, where the module has several. */
  face: string | null;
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
  module: string | null;
  face: string | null;
}

const SERVABLE_COLUMNS =
  "f.id, f.version, f.name, f.ext, f.bytes, f.r2_key, f.sha256, f.crc32, f.updated_at, f.folder_id, f.module, f.face";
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
  module: r.module,
  face: r.face,
});

const pinnedSql = (pinned: Pinned | null) => (pinned ? ` AND ${sessionAlive("f.user_id")}` : "");
const pinnedBinds = (pinned: Pinned | null): unknown[] => (pinned ? [pinned.publicId, pinned.now] : []);

/**
 * In place of a pin: an admin's look at what a public page showed (public/review.ts), on nobody's phone session. The
 * suspension of the account does not end it, or no appeal against one could be answered. No route of a member names it.
 */
export const ADMIN_LOOK = "admin_look";

/** The refs that are servable right now, by id, in one query per 90. A ref naming another version is not servable. */
export async function servable(
  db: Db,
  userId: string,
  refs: readonly Ref[],
  by: Pinned | typeof ADMIN_LOOK | null,
): Promise<Map<string, Servable>> {
  const found = new Map<string, Servable>();
  const pinned = by === ADMIN_LOOK ? null : by;
  const rule = by === ADMIN_LOOK ? KEPT_WHERE : by?.small ? PICTURED_WHERE : SERVABLE_WHERE;
  const first = pinned ? 4 : 2;
  for (const part of chunks(refs)) {
    const { results } = await db
      .prepare(
        `SELECT ${SERVABLE_COLUMNS} FROM ${SERVABLE_FROM} WHERE f.user_id = ?1 AND ${rule}${pinnedSql(pinned)}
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

interface DerivedState {
  state: "none" | "preparing" | "ready" | "failed";
  stage: string | null;
  /** The converter's code when the state is failed or a skip is held to the next day (convert/codes.ts); null otherwise. */
  error: string | null;
  pages: number | null;
  fontsMissing: string[];
  /** What the conversion read from the file; null before it ends or when it found nothing. */
  info: Info | null;
  /** The pages have transitions or movement of their own. */
  motion: boolean;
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
  trashedAt: number | null;
  purgeAfter: number | null;
  disabled: boolean;
  derived: DerivedState;
  /** The module's id when the file is one; else null. */
  module: string | null;
  /** Which face of that module it shows, where the module has several. */
  face: string | null;
  space: Space;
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
  trashed_at: number | null;
  purge_after: number | null;
  disabled_at: number | null;
  d_status: string | null;
  d_stage: string | null;
  d_error: string | null;
  d_pages: number | null;
  d_fonts: string | null;
  d_meta: string | null;
  d_motion: number | null;
  module: string | null;
  face: string | null;
  space: Space;
}

const ROW_SQL = `SELECT f.id, f.version, f.name, f.ext, f.bytes, f.status, f.refusal, f.created_at, f.updated_at, f.last_presented_at,
  f.opened_at, f.folder_id, f.trashed_at, f.purge_after, f.disabled_at, f.module, f.face, f.space,
  d.status AS d_status, d.stage AS d_stage, d.error AS d_error, d.pages AS d_pages, d.fonts_missing AS d_fonts, d.meta AS d_meta, d.has_motion AS d_motion
  FROM library_file f LEFT JOIN derived d ON d.file_id = f.id AND d.version = f.version
  WHERE f.user_id = ?1 AND f.status != 'purged' AND ${listed("f.")}`;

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
 * reads preparing, and either carries its code for the page's one line. One a switch made stays none. A
 * file a screen shows unconverted is none too when its conversion failed without its own doing (RETRYABLE).
 */
function derivedStateOf(
  status: string | null,
  error: string | null,
  ext: string,
): Pick<DerivedState, "state" | "error"> {
  if (status !== "skipped") {
    const state = DERIVED_STATE[status ?? ""] ?? "none";
    const whole = isFormat(ext) && presentable(ext, false) && isRetryable(error ?? "");
    if (state === "failed" && whole) return { state: "none", error: null };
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
  trashedAt: r.trashed_at,
  purgeAfter: r.purge_after,
  disabled: r.disabled_at !== null,
  module: r.module,
  face: r.face,
  space: r.space,
  derived: {
    ...derivedStateOf(r.d_status, r.d_error, r.ext),
    stage: r.d_stage,
    pages: r.d_pages,
    fontsMissing: fontsOf(r.d_fonts),
    info: infoOf(r.d_meta),
    motion: r.d_motion === 1,
  },
});

/** One file of this owner that has not been purged, trashed or not; null for an unknown or foreign id (LIB-01). */
export async function fileRow(db: Db, userId: string, id: string): Promise<FileRow | null> {
  const row = await db.prepare(`${ROW_SQL} AND f.id = ?2`).bind(userId, id).first<DbFile>();
  return row ? rowOf(row) : null;
}

const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const newestFirst = (a: FileRow, b: FileRow): number => b.updatedAt - a.updatedAt || byId(b.id, a.id);
/** The longest id a route accepts. */
export const ID_MAX_CHARS = 64;
/** The trash's order: by due time, soonest first. */
const trashOrder = (a: FileRow, b: FileRow): number => (a.purgeAfter ?? 0) - (b.purgeAfter ?? 0) || byId(a.id, b.id);

/** Every file of the owner in one view, for the whole-library read: the files view's rows in every folder, or the trash's own rows. */
export async function allFiles(db: Db, userId: string, view: View): Promise<FileRow[]> {
  const { results } = await db
    .prepare(`${ROW_SQL} AND f.trashed_at IS ${view === "trash" ? "NOT NULL AND f.trashed_via IS NULL" : "NULL"}`)
    .bind(userId)
    .all<DbFile>();
  return results.map(rowOf).sort(view === "trash" ? trashOrder : newestFirst);
}

/** Opening a file (a preview or download link minted) is its last use; only this owner's row can change. */
export async function markOpened(db: Db, userId: string, id: string, now: number): Promise<void> {
  await db.prepare("UPDATE library_file SET opened_at = ?3 WHERE user_id = ?1 AND id = ?2").bind(userId, id, now).run();
}

export interface Overview {
  quota: { used: number; reserved: number; limit: number };
  /** Every file in the trash, those a trashed folder took among them. */
  trashBytes: number;
}

export async function overview(db: Db, userId: string, defaultQuota: number): Promise<Overview> {
  const user = await db
    .prepare(
      `SELECT used_bytes AS used, reserved_bytes AS reserved, COALESCE(quota_bytes, ?2) AS "limit",
         (SELECT COALESCE(SUM(bytes), 0) FROM library_file
          WHERE user_id = ?1 AND trashed_at IS NOT NULL AND status != 'purged') AS trashBytes
       FROM app_user WHERE id = ?1`,
    )
    .bind(userId, defaultQuota)
    .first<Overview["quota"] & { trashBytes: number }>();
  const { trashBytes, ...quota } = user ?? { used: 0, reserved: 0, limit: defaultQuota, trashBytes: 0 };
  return { quota, trashBytes };
}

export type Change = "ok" | "not_found" | "bad_request";

const OWNED = "user_id = ?1 AND id = ?2 AND status != 'purged'";

/** The base name replaces the stem and the extension stays; a rename is not a content change, so `updated_at` stays. */
export async function rename(db: BatchDb, userId: string, id: string, base: string, now: number): Promise<Change> {
  const row = await db
    .prepare(`SELECT ext, folder_id, space FROM library_file WHERE ${OWNED} AND ${listed()} AND trashed_at IS NULL`)
    .bind(userId, id)
    .first<{ ext: string; folder_id: string | null; space: Space }>();
  if (!row) return "not_found";
  const wanted = renamed(base, row.ext);
  if (wanted === null) return "bad_request";
  const name = await freeName(db, userId, wanted, id, row.folder_id, row.space);
  const [done] = await db.batch([
    db
      .prepare(`UPDATE library_file SET name = ?3 WHERE ${OWNED} AND trashed_at IS NULL AND ext = ?4`)
      .bind(userId, id, name, row.ext),
    touchDraft(db, userId, now, [id]),
  ]);
  return done?.meta.changes === 1 ? "ok" : "not_found";
}

/**
 * The name a new or renamed file keeps (D20): `wanted`, or with ` 2`, ` 3` when another of the owner's files in
 * the same folder (null: the top of `space`) that is not in the trash already has it, compared without case. `exceptId`
 * is the file being renamed. A race between two writers can still leave a twin; both files are kept either way.
 */
export async function freeName(
  db: Db,
  userId: string,
  wanted: string,
  exceptId: string | null,
  folderId: string | null,
  space: Space,
): Promise<string> {
  const held = await liveNamed(db, userId, folderId, space);
  return suffixed(wanted, new Set(held.filter((f) => f.id !== exceptId).map((f) => f.name.toLowerCase())));
}

/** The ids of the owner's live files at a place named `name`, compared without case: what a Replace trashes. */
export async function holdersOf(
  db: Db,
  userId: string,
  name: string,
  folderId: string | null,
  space: Space,
): Promise<string[]> {
  return (await liveNamed(db, userId, folderId, space))
    .filter((f) => f.name.toLowerCase() === name.toLowerCase())
    .map((f) => f.id);
}

/**
 * The files that hold a name, among those not in the trash: what an added, renamed, moved or copied file is numbered
 * against, and what a Replace bins. A refused upload holds none, since the list never shows it.
 */
export const NAME_HELD = "status NOT IN ('purged', 'refused')";

/** Folded in JS, not SQL: SQLite's lower() is ASCII-only, so "Été" and "été" would not collide. */
async function liveNamed(
  db: Db,
  userId: string,
  folderId: string | null,
  space: Space,
): Promise<{ id: string; name: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name FROM library_file WHERE user_id = ?1 AND trashed_at IS NULL AND ${NAME_HELD} AND ${atPlace("folder_id", 2, 3)}`,
    )
    .bind(userId, folderId, space)
    .all<{ id: string; name: string }>();
  return results;
}

/** Into the trash, due `trashDays` on. */
export const trashStatement = (db: Db, userId: string, id: string, now: number, trashDays: number): Statement =>
  db
    .prepare(`UPDATE library_file SET trashed_at = ?3, purge_after = ?4 WHERE ${OWNED} AND trashed_at IS NULL`)
    .bind(userId, id, now, now + trashDays * DAY_MS);

/**
 * Back from the trash while it is more than the margin from due. The purge takes `purge_after <= now`, so the two sets
 * never meet.
 */
export const restoreStatement = (db: Db, userId: string, id: string, now: number): Statement =>
  db
    .prepare(
      `UPDATE library_file SET trashed_at = NULL, purge_after = NULL, ${backInPlace("library_file")}
       WHERE ${OWNED} AND trashed_at IS NOT NULL AND trashed_via IS NULL AND purge_after > ?3`,
    )
    .bind(userId, id, now + RESTORE_MARGIN_MS);

/**
 * Delete Now and Empty Trash: the trashed rows named (or all of them) become due at once, which closes restore, and
 * the purge alarm does the rest. Returns how many became due.
 */
const dueIn =
  (table: "library_file" | "library_link", kept = "") =>
  async (db: Db, userId: string, ids: readonly string[] | "all", now: number): Promise<number> => {
    const due = `UPDATE ${table} SET purge_after = ?2 WHERE user_id = ?1 AND trashed_at IS NOT NULL${kept} AND purge_after > ?2`;
    let n = 0;
    for (const part of ids === "all" ? [null] : chunks(ids)) {
      const done = await db
        .prepare(part ? `${due} AND id IN (${marks(3, part.length)})` : due)
        .bind(userId, now - 1, ...(part ?? []))
        .run();
      n += done.meta.changes;
    }
    return n;
  };
export const makeDue = dueIn("library_file", " AND status != 'purged'");
export const makeLinksDue = dueIn("library_link");

/** What the library source lists: all of the owner's, what lies on their page too, the newest first, at most `limit`. `preparing`: a native file's conversion waits or runs now, not one held to the next day; any other's is not final yet. `held`: a daily cap stopped it (not `busy`, which may start again any minute). `only`: of these refs alone, at most one query's worth. */
export async function servableRecent(
  db: Db,
  userId: string,
  pinned: Pinned | null,
  limit: number,
  only: readonly Ref[] | null = null,
): Promise<(Servable & { fontsMissing: string[]; preparing: boolean; held: boolean })[]> {
  // Of none (links alone are added): an empty IN reads the owner's whole table.
  if (only?.length === 0) return [];
  const first = pinned ? 4 : 2;
  const named = only ? ` AND f.id IN (${marks(first + 1, only.length)})` : ` AND ${listed("f.")}`;
  const { results } = await db
    .prepare(
      `SELECT ${SERVABLE_COLUMNS}, d.status AS d_status, d.stage AS d_stage, d.error AS d_error, CASE WHEN ${FINAL_SQL} THEN d.fonts_missing END AS d_fonts
       FROM ${SERVABLE_FROM} LEFT JOIN derived d ON d.file_id = f.id AND d.version = f.version AND d.owner_kind = 'library'
       WHERE ${SERVABLE_SQL}${pinnedSql(pinned)}
       AND ${LISTED_SQL}${named}
       ORDER BY f.updated_at DESC, f.id LIMIT ?${first}`,
    )
    .bind(userId, ...pinnedBinds(pinned), limit, ...(only ?? []).map((r) => r.id))
    .all<ServableRow & Pick<DbFile, "d_status" | "d_stage" | "d_error" | "d_fonts">>();
  const wanted = only ? results.filter((r) => only.some((o) => o.id === r.id && o.version === r.version)) : results;
  return wanted.map((r) => {
    const { state, error } = derivedStateOf(r.d_status, r.d_error, r.ext);
    const asItIs = isFormat(r.ext) && (isNative(r.ext) || isModule(r.ext));
    const preparing = asItIs ? state === "preparing" && error === null : !isFinal(r.d_status ?? "", r.d_stage);
    const held = state === "preparing" && error !== null && error !== "busy";
    return { ...servableOf(r), fontsMissing: fontsOf(r.d_fonts), preparing, held };
  });
}

/** The approve's batch: the files a screen was just given are the last presented. Only this owner's rows can change. */
export function markPresented(db: Db, userId: string, ids: readonly string[], now: number): Statement[] {
  return chunks(ids).map((part) =>
    db
      .prepare(`UPDATE library_file SET last_presented_at = ?2 WHERE user_id = ?1 AND id IN (${marks(3, part.length)})`)
      .bind(userId, now, ...part),
  );
}
